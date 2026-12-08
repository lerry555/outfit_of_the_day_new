// lib/screens/add_clothing_screen.dart

import 'dart:async';
import 'dart:io';
import 'dart:ui' show ImageFilter;
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart'; // compute
import 'package:image_picker/image_picker.dart';
import 'package:file_picker/file_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:path/path.dart' as p;
import 'package:image/image.dart' as img;

import 'package:crop_your_image/crop_your_image.dart';

import '../constants/app_constants.dart';
import '../Services/color_naming_service.dart';
import '../Services/clothing_analyzer_pipeline.dart';
import '../Services/product_link_analyzer_service.dart';
import '../Services/product_link_image_cleanup.dart';
import '../Services/product_link_owned_image_handoff.dart';
import '../Services/product_link_url_fallback.dart';
import '../Services/wardrobe_write_path_cutover.dart';
import '../Services/add_clothing_v2_save_coordinator.dart';
import '../Services/add_clothing_analyzer_mapper.dart';
import 'wardrobe_set_screens.dart';
import '../Services/wardrobe_v2_edit_prepopulation.dart';
import '../domain/wardrobe_v2/wardrobe_ontology_v2.dart';
import '../utils/add_clothing_image_prep.dart';
import '../utils/product_link_image_resolve.dart';
import '../utils/product_link_url_sanitize.dart';
import '../utils/wardrobe_image_url_priority.dart';
import '../data/clothing_knowledge_base.dart';
import '../domain/wardrobe_v2/wardrobe_v1_retirement.dart';
import '../widgets/category_picker.dart';
import '../widgets/clothing_image_preview.dart';
import '../widgets/home/home_luxury_palette.dart';
import '../widgets/ootd_cta_system.dart';
import '../widgets/ootd_luxury_background.dart';
import '../widgets/wardrobe_questionnaire_save_button.dart';
import 'stylist_chat_screen.dart';

/// Home screen gold accent for Add Clothing labels and highlights.
const bool _useDirectCatalogUploads = bool.fromEnvironment(
  'CATALOG_DIRECT_UPLOADS',
);
const String _catalogUploadMode = 'confirmed-catalog-v2';

/// Photo preflight must not [Navigator.pushReplacement] when the caller needs
/// the saved item id. Replacement completes the preflight route with null and
/// drops the Set/component capture result.
Future<void> continueAddClothingFromPreflight({
  required NavigatorState navigator,
  required Route<Object?> formRoute,
  required bool returnItemId,
}) async {
  if (returnItemId) {
    final result = await navigator.push<Object?>(formRoute);
    navigator.pop(result);
    return;
  }
  navigator.pushReplacement<Object?, Object?>(formRoute);
}

TextStyle _addClothingLabelStyle(BuildContext context) => TextStyle(
  color: AppSurfacePalette.of(context).accent.withOpacity(0.92),
  fontWeight: FontWeight.w600,
);

ThemeData _addClothingFormTheme(BuildContext context) {
  return Theme.of(context).copyWith(
    colorScheme: Theme.of(context).colorScheme.copyWith(
      primary: AppSurfacePalette.of(context).accent,
      secondary: AppSurfacePalette.of(context).accent,
    ),
    inputDecorationTheme: InputDecorationTheme(
      labelStyle: _addClothingLabelStyle(context),
      floatingLabelStyle: _addClothingLabelStyle(context),
      focusColor: AppSurfacePalette.of(context).accent,
    ),
  );
}

/// ✅ ROTATE helper mimo UI thread (encode/decode je ťažké)
Uint8List _rotateJpgBytes(Map<String, dynamic> args) {
  final Uint8List bytes = args['bytes'] as Uint8List;
  final int angle = args['angle'] as int;

  final decoded = img.decodeImage(bytes);
  if (decoded == null) return bytes;

  final rotated = img.copyRotate(decoded, angle: angle);
  return Uint8List.fromList(img.encodeJpg(rotated, quality: 95));
}

/// ✅ PREP helper mimo UI thread:
/// - decode + resize na rozumnú veľkosť (zrýchli crop UI)
/// - používa sa LEN pre editáciu, nie finálny upload
Uint8List _prepareJpgForEditing(Map<String, dynamic> args) {
  final Uint8List bytes = args['bytes'] as Uint8List;
  final int maxSide = args['maxSide'] as int;

  final decoded = img.decodeImage(bytes);
  if (decoded == null) return bytes;

  final int w = decoded.width;
  final int h = decoded.height;
  final int longest = w > h ? w : h;

  img.Image out = decoded;

  // ✅ zmenšujeme len keď je fotka fakt veľká (typicky z mobilu)
  if (longest > maxSide) {
    final double scale = maxSide / longest;
    final int nw = (w * scale).round();
    final int nh = (h * scale).round();

    out = img.copyResize(
      decoded,
      width: nw,
      height: nh,
      interpolation: img.Interpolation.average,
    );
  }

  return Uint8List.fromList(img.encodeJpg(out, quality: 95));
}

/// ✅ UPLOAD helper mimo UI thread is [prepareJpgForUpload].

bool isValidProductLinkUrl(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return false;
  var candidate = trimmed;
  if (!candidate.contains('://')) {
    candidate = 'https://$candidate';
  }
  final uri = Uri.tryParse(candidate);
  if (uri == null) return false;
  final validScheme = uri.scheme == 'http' || uri.scheme == 'https';
  final hasHost = uri.host.isNotEmpty;
  debugPrint(
    '[ADD_CLOTHING_LINK] validate url="$trimmed" normalized="$candidate" '
    'valid=${validScheme && hasHost}',
  );
  return validScheme && hasHost;
}

String normalizeProductLinkUrl(String raw) {
  final trimmed = raw.trim();
  final withScheme = trimmed.contains('://') ? trimmed : 'https://$trimmed';
  return canonicalProductLinkUrl(withScheme);
}

/// Copies a picked/cropped wardrobe photo into app-private cache only (never public gallery).
Future<File> storeAddClothingImageInternally(
  File source, {
  String stage = 'picked',
}) async {
  final dir = await getTemporaryDirectory();
  final internalDir = Directory(p.join(dir.path, 'ootd_add_clothing'));
  if (!await internalDir.exists()) {
    await internalDir.create(recursive: true);
  }
  final outPath = p.join(
    internalDir.path,
    'ootd_${stage}_${DateTime.now().millisecondsSinceEpoch}.jpg',
  );
  final out = File(outPath);
  await out.writeAsBytes(await source.readAsBytes(), flush: true);
  debugPrint(
    '[ADD_CLOTHING_IMAGE] picked/cropped image stored internally only, not saved to gallery',
  );
  return out;
}

class AddClothingScreen extends StatefulWidget {
  static const _switchToSetResult = '__switch_to_set__';
  final Map<String, dynamic>? initialData;
  final String? imageUrl;

  /// Product image shown immediately on the analyzing screen (product link flow).
  final String? initialProductImageUrl;
  final String? itemId;
  final bool isEditing;
  final bool returnItemId;
  final VoidCallback? onAnalyzerRequest;

  const AddClothingScreen({
    super.key,
    this.initialData,
    this.imageUrl,
    this.initialProductImageUrl,
    this.itemId,
    this.isEditing = false,
    this.returnItemId = false,
    this.onAnalyzerRequest,
  });

  /// ✅ Bottom sheet picker (kamera prvá) -> potom otvorí Preflight (otáčanie + crop)
  static Future<String?> openFromPicker(
    BuildContext context, {
    bool componentMode = false,
    VoidCallback? onAnalyzerRequest,
  }) async {
    final picker = ImagePicker();

    final choice = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      showDragHandle: false,
      builder: (sheetCtx) {
        Widget glassCard({
          required Widget child,
          EdgeInsets? padding,
          double opacity = 0.06,
          BorderRadius? radius,
        }) {
          // A full-screen backdrop blur over the animated Home surface can
          // block Android emulator input long enough to trigger an ANR.
          // Keep the same translucent card without the expensive live blur.
          return Container(
            padding: padding ?? const EdgeInsets.all(16),
            decoration: BoxDecoration(
              borderRadius: radius ?? BorderRadius.circular(24),
              color: AppSurfacePalette.of(
                context,
              ).scrimInk.withOpacity(opacity),
              border: Border.all(
                color: AppSurfacePalette.of(
                  context,
                ).scrimInk.withValues(alpha: 0.1),
              ),
            ),
            child: child,
          );
        }

        Widget actionCard({
          required IconData icon,
          required String title,
          required String subtitle,
          required VoidCallback onTap,
          bool primary = false,
        }) {
          return InkWell(
            borderRadius: BorderRadius.circular(26),
            onTap: onTap,
            child: Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(26),
                color: AppSurfacePalette.of(
                  context,
                ).scrimInk.withOpacity(primary ? 0.10 : 0.06),
                border: Border.all(
                  color: primary
                      ? AppSurfacePalette.of(context).scrimInk.withOpacity(0.16)
                      : AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.1),
                ),
              ),
              child: Row(
                children: [
                  Container(
                    width: 56,
                    height: 56,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: AppSurfacePalette.of(
                        context,
                      ).scrimInk.withOpacity(0.10),
                      border: Border.all(
                        color: AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.1),
                      ),
                    ),
                    child: Icon(
                      icon,
                      color: AppSurfacePalette.of(context).scrimInk,
                      size: 26,
                    ),
                  ),
                  const SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          style: TextStyle(
                            color: AppSurfacePalette.of(context).scrimInk,
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 5),
                        Text(
                          subtitle,
                          style: TextStyle(
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.6),
                            fontSize: 13,
                            height: 1.3,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 10),
                  Container(
                    width: 38,
                    height: 38,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: AppSurfacePalette.of(
                        context,
                      ).scrimInk.withOpacity(0.08),
                      border: Border.all(
                        color: AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.1),
                      ),
                    ),
                    child: Icon(
                      Icons.arrow_forward_ios_rounded,
                      color: AppSurfacePalette.of(
                        context,
                      ).scrimInk.withValues(alpha: 0.7),
                      size: 15,
                    ),
                  ),
                ],
              ),
            ),
          );
        }

        return Container(
          height: MediaQuery.of(sheetCtx).size.height,
          decoration: BoxDecoration(
            color: AppSurfacePalette.of(context).bgBottom,
          ),
          child: OotdLuxuryBackground(
            child: SafeArea(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(18, 14, 18, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        OotdBackButton(
                          onTap: () => Navigator.pop(sheetCtx),
                          size: 42,
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                'Pridať oblečenie',
                                style: OotdHeaderStyle.screenTitle(
                                  context,
                                  fontSize: 20,
                                  fontWeight: FontWeight.w900,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                'Vyber spôsob pridania oblečenia',
                                style: OotdHeaderStyle.subtitle(context),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 90),

                    glassCard(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                Icons.lightbulb_outline_rounded,
                                color: AppSurfacePalette.of(
                                  context,
                                ).scrimInk.withValues(alpha: 0.7),
                                size: 18,
                              ),
                              SizedBox(width: 8),
                              Text(
                                "Tipy pre najlepšiu fotku",
                                style: TextStyle(
                                  color: AppSurfacePalette.of(context).scrimInk,
                                  fontWeight: FontWeight.w800,
                                  fontSize: 15,
                                ),
                              ),
                            ],
                          ),
                          SizedBox(height: 12),
                          _TipRow(
                            icon: Icons.check_rounded,
                            text: "Celý kúsok maj v zábere",
                          ),
                          _TipRow(
                            icon: Icons.check_rounded,
                            text: "Jednoduché pozadie",
                          ),
                          _TipRow(
                            icon: Icons.check_rounded,
                            text: "Dobré svetlo",
                          ),
                        ],
                      ),
                    ),

                    const SizedBox(height: 28),

                    actionCard(
                      icon: Icons.camera_alt_rounded,
                      title: "Odfotiť",
                      subtitle: "Použiť kameru",
                      primary: true,
                      onTap: () => Navigator.pop(sheetCtx, 'camera'),
                    ),

                    if (!componentMode) ...[
                      const SizedBox(height: 14),
                      actionCard(
                        icon: Icons.interests_rounded,
                        title: 'Pridať set / súpravu',
                        subtitle: 'Dva až šesť samostatne odfotených kúskov',
                        onTap: () => Navigator.pop(sheetCtx, 'set'),
                      ),
                    ],

                    const SizedBox(height: 14),

                    actionCard(
                      icon: Icons.photo_library_rounded,
                      title: "Vybrať z galérie",
                      subtitle: "Použiť existujúcu fotku oblečenia",
                      onTap: () => Navigator.pop(sheetCtx, 'gallery'),
                    ),

                    const SizedBox(height: 14),

                    actionCard(
                      icon: Icons.link_rounded,
                      title: 'Pridať cez link',
                      subtitle: 'Zara, AboutYou, Zalando, H&M a ďalšie obchody',
                      onTap: () => Navigator.pop(sheetCtx, 'link'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );

    if (choice == null) return null;

    if (choice == 'set') {
      if (!context.mounted) return null;
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => WardrobeSetCreationScreen(
            captureNewItem: (hostContext, trackRequest) =>
                AddClothingScreen.openFromPicker(
                  hostContext,
                  componentMode: true,
                  onAnalyzerRequest: trackRequest,
                ),
          ),
        ),
      );
      return null;
    }

    if (choice == 'link') {
      if (!context.mounted) return null;
      Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => const _AddClothingProductLinkScreen(),
        ),
      );
      return null;
    }

    File? pickedFile;

    if (choice == 'camera') {
      final XFile? x = await picker.pickImage(
        source: ImageSource.camera,
        imageQuality: 90,
      );

      if (x == null) return null;
      pickedFile = File(x.path);
    } else if (choice == 'gallery') {
      final result = await FilePicker.platform.pickFiles(
        type: FileType.image,
        allowMultiple: false,
        withData: false,
        dialogTitle: 'Vyber fotku',
        // Avoid FilePicker Android compression — it writes to public Pictures/.
        allowCompression: false,
        compressionQuality: 0,
      );

      if (result == null || result.files.isEmpty) return null;

      final path = result.files.single.path;
      if (path == null) return null;

      pickedFile = await storeAddClothingImageInternally(
        File(path),
        stage: 'picked',
      );
    }

    if (pickedFile == null) return null;

    if (choice == 'camera') {
      pickedFile = await storeAddClothingImageInternally(
        pickedFile,
        stage: 'picked',
      );
    }
    final selectedFile = pickedFile;

    // ignore: use_build_context_synchronously
    final result = await Navigator.of(context).push<Object?>(
      MaterialPageRoute(
        builder: (_) => _PhotoPreflightScreen(
          localFile: selectedFile,
          returnItemId: componentMode,
          componentMode: componentMode,
          onAnalyzerRequest: onAnalyzerRequest,
        ),
      ),
    );
    if (result == _switchToSetResult && !componentMode) {
      if (!context.mounted) return null;
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => WardrobeSetCreationScreen(
            captureNewItem: (hostContext, trackRequest) =>
                AddClothingScreen.openFromPicker(
                  hostContext,
                  componentMode: true,
                  onAnalyzerRequest: trackRequest,
                ),
          ),
        ),
      );
      return null;
    }
    return result is String ? result : null;
  }

  @override
  State<AddClothingScreen> createState() => _AddClothingScreenState();
}

class _TipRow extends StatelessWidget {
  final IconData icon;
  final String text;
  const _TipRow({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            icon,
            size: 18,
            color: AppSurfacePalette.of(
              context,
            ).scrimInk.withValues(alpha: 0.7),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 13,
                color: AppSurfacePalette.of(
                  context,
                ).scrimInk.withValues(alpha: 0.7),
                height: 1.3,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// =======================================================
/// ✅ PRE-FLIGHT (otáčanie + crop v appke)
/// - Rotate = okamžitý (len vizuálne, bez sekania)
/// - Rotácia sa "upečie" do bytes iba pri Orezať alebo Potvrdiť
/// - Crop bez hýbania obrázka (interactive: false)
/// =======================================================
class _PhotoPreflightScreen extends StatefulWidget {
  final File localFile;
  final bool returnItemId;
  final bool componentMode;
  final VoidCallback? onAnalyzerRequest;
  const _PhotoPreflightScreen({
    required this.localFile,
    required this.returnItemId,
    required this.componentMode,
    this.onAnalyzerRequest,
  });

  @override
  State<_PhotoPreflightScreen> createState() => _PhotoPreflightScreenState();
}

class _PhotoPreflightScreenState extends State<_PhotoPreflightScreen> {
  bool _saving = false;

  Uint8List? _imageBytes;
  Uint8List? _rawBytes;

  int _quarterTurns = 0;

  final CropController _cropController = CropController();
  bool _isCropping = false;

  bool _cropPreparing = false;
  Uint8List? _cropBytesReady;

  @override
  void initState() {
    super.initState();
    _loadInitial();
  }

  Future<void> _loadInitial() async {
    final b = await widget.localFile.readAsBytes();
    if (!mounted) return;

    setState(() {
      _rawBytes = Uint8List.fromList(b);
      _imageBytes = Uint8List.fromList(b);
    });

    _prepareBaseBytesInBackground();
  }

  Future<void> _prepareBaseBytesInBackground() async {
    if (_rawBytes == null) return;

    try {
      final prepared = await compute(_prepareJpgForEditing, {
        'bytes': _rawBytes!,
        'maxSide': 2048,
      });

      if (!mounted) return;
      setState(() {
        _imageBytes = prepared;
      });
    } catch (_) {
      if (!mounted) return;
    }
  }

  Future<Uint8List> _bakeRotationIfNeeded(Uint8List inputBytes) async {
    final turns = _quarterTurns % 4;
    if (turns == 0) return inputBytes;

    final angle = 90 * turns;

    final out = await compute(_rotateJpgBytes, {
      'bytes': inputBytes,
      'angle': angle,
    });

    return out;
  }

  Future<void> _continueWithBytes(Uint8List bytes) async {
    final dir = await getTemporaryDirectory();
    final internalDir = Directory(p.join(dir.path, 'ootd_add_clothing'));
    if (!await internalDir.exists()) {
      await internalDir.create(recursive: true);
    }
    final outPath = p.join(
      internalDir.path,
      'ootd_cropped_${DateTime.now().millisecondsSinceEpoch}.jpg',
    );
    final outFile = File(outPath);
    await outFile.writeAsBytes(bytes, flush: true);
    debugPrint(
      '[ADD_CLOTHING_IMAGE] picked/cropped image stored internally only, not saved to gallery',
    );

    if (!mounted) return;
    final formRoute = MaterialPageRoute<Object?>(
      builder: (_) => _AddClothingEntryPoint(
        localFile: outFile,
        returnItemId: widget.returnItemId,
        onAnalyzerRequest: widget.onAnalyzerRequest,
      ),
    );
    // pushReplacement completes the preflight route with null immediately.
    // Component/Set capture must receive the saved item id, so keep preflight
    // on the stack and pop it with the form result.
    await continueAddClothingFromPreflight(
      navigator: Navigator.of(context),
      formRoute: formRoute,
      returnItemId: widget.returnItemId,
    );
  }

  Future<void> _enterCropMode() async {
    if (_saving) return;
    if (_imageBytes == null) return;

    setState(() {
      _isCropping = true;
      _cropPreparing = true;
      _cropBytesReady = null;
    });

    try {
      final baked = await _bakeRotationIfNeeded(_imageBytes!);

      if (!mounted) return;
      setState(() {
        _cropBytesReady = baked;
        _quarterTurns = 0;
        _cropPreparing = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _cropPreparing = false;
        _isCropping = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Nepodarilo sa pripraviť orez. ($e)')),
      );
    }
  }

  Future<void> _exitCropMode() async {
    if (_saving) return;
    setState(() {
      _isCropping = false;
      _cropPreparing = false;
      _cropBytesReady = null;
    });
  }

  Future<void> _confirm() async {
    if (_saving) return;
    if (_imageBytes == null) return;

    if (_isCropping) {
      if (_cropPreparing) return;
      setState(() => _saving = true);
      _cropController.crop();
      return;
    }

    setState(() => _saving = true);
    try {
      final baked = await _bakeRotationIfNeeded(_imageBytes!);
      if (!mounted) return;

      _quarterTurns = 0;
      await _continueWithBytes(baked);
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Nepodarilo sa pripraviť fotku. ($e)')),
      );
    }
  }

  Widget _glassCard({required Widget child, EdgeInsets? padding}) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(22),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
        child: Container(
          padding: padding ?? const EdgeInsets.all(16),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: AppSurfacePalette.of(context).border),
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                AppSurfacePalette.of(context).surfaceSoft.withOpacity(0.52),
                AppSurfacePalette.of(context).surface.withOpacity(0.38),
                AppSurfacePalette.of(context).bgMid.withOpacity(0.42),
              ],
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withOpacity(0.35),
                blurRadius: 24,
                offset: const Offset(0, 14),
              ),
              BoxShadow(
                color: AppSurfacePalette.of(context).accent.withOpacity(0.06),
                blurRadius: 28,
                spreadRadius: -4,
              ),
            ],
          ),
          child: child,
        ),
      ),
    );
  }

  Widget _tipCard() {
    return _glassCard(
      padding: const EdgeInsets.all(14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.auto_awesome_rounded,
            size: 20,
            color: AppSurfacePalette.of(context).accent.withOpacity(0.95),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text.rich(
              TextSpan(
                style: const TextStyle(fontSize: 13.5, height: 1.4),
                children: [
                  TextSpan(
                    text: 'Tip: ',
                    style: TextStyle(
                      color: AppSurfacePalette.of(context).textSecondary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  TextSpan(
                    text:
                        'Nech je kúsok celý v zábere a čo najmenej pozadia. '
                        'Výsledok bude čistejší a AI presnejšia.',
                    style: TextStyle(
                      color: AppSurfacePalette.of(
                        context,
                      ).textSecondary.withOpacity(0.92),
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bytes = _imageBytes;

    return Scaffold(
      backgroundColor: AppSurfacePalette.of(context).bgBottom,
      body: OotdLuxuryBackground(
        child: SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                child: _glassCard(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 12,
                  ),
                  child: Row(
                    children: [
                      OotdBackButton(onTap: () => Navigator.pop(context)),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Úprava fotky',
                              style: OotdHeaderStyle.screenTitle(
                                context,
                                fontSize: 17,
                              ),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              _isCropping
                                  ? 'Orež oblečenie čo najpresnejšie'
                                  : 'Otoč alebo orež pred spracovaním',
                              style: OotdHeaderStyle.subtitle(context),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                child: _tipCard(),
              ),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                  child: _glassCard(
                    padding: const EdgeInsets.all(12),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(18),
                      child: Stack(
                        children: [
                          Positioned.fill(
                            child: bytes == null
                                ? const Center(
                                    child: CircularProgressIndicator(),
                                  )
                                : _isCropping
                                ? (_cropPreparing || _cropBytesReady == null)
                                      ? Center(
                                          child: Column(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              SizedBox(
                                                width: 22,
                                                height: 22,
                                                child:
                                                    CircularProgressIndicator(
                                                      strokeWidth: 2,
                                                      color:
                                                          AppSurfacePalette.of(
                                                            context,
                                                          ).accent,
                                                    ),
                                              ),
                                              const SizedBox(height: 10),
                                              Text(
                                                'Pripravujem orez…',
                                                style: TextStyle(
                                                  color:
                                                      AppSurfacePalette.of(
                                                        context,
                                                      ).textPrimary.withOpacity(
                                                        0.88,
                                                      ),
                                                  fontWeight: FontWeight.w700,
                                                ),
                                              ),
                                            ],
                                          ),
                                        )
                                      : Crop(
                                          controller: _cropController,
                                          image: _cropBytesReady!,
                                          onCropped: (CropResult result) async {
                                            final Uint8List? croppedBytes =
                                                result is CropSuccess
                                                ? result.croppedImage
                                                : null;

                                            if (croppedBytes == null) {
                                              if (!mounted) return;
                                              setState(() => _saving = false);
                                              ScaffoldMessenger.of(
                                                context,
                                              ).showSnackBar(
                                                const SnackBar(
                                                  content: Text(
                                                    'Orezanie bolo zrušené.',
                                                  ),
                                                ),
                                              );
                                              return;
                                            }

                                            if (!mounted) return;
                                            setState(() {
                                              _imageBytes = croppedBytes;
                                              _isCropping = false;
                                              _cropPreparing = false;
                                              _cropBytesReady = null;
                                              _saving = false;
                                              _quarterTurns = 0;
                                            });

                                            try {
                                              await _continueWithBytes(
                                                croppedBytes,
                                              );
                                            } catch (e) {
                                              if (!mounted) return;
                                              setState(() => _saving = false);
                                              ScaffoldMessenger.of(
                                                context,
                                              ).showSnackBar(
                                                SnackBar(
                                                  content: Text(
                                                    'Nepodarilo sa uložiť orez. ($e)',
                                                  ),
                                                ),
                                              );
                                            }
                                          },
                                          aspectRatio: null,
                                          baseColor: Colors.black,
                                          maskColor: Colors.black.withOpacity(
                                            0.55,
                                          ),
                                          radius: 0,
                                          interactive: false,
                                          willUpdateScale: (_) => false,
                                          cornerDotBuilder:
                                              (size, edgeAlignment) =>
                                                  DotControl(
                                                    color: AppSurfacePalette.of(
                                                      context,
                                                    ).accent,
                                                    padding: 4,
                                                  ),
                                        )
                                : Center(
                                    child: RotatedBox(
                                      quarterTurns: _quarterTurns,
                                      child: Image.memory(
                                        bytes,
                                        fit: BoxFit.contain,
                                      ),
                                    ),
                                  ),
                          ),
                          Positioned.fill(
                            child: IgnorePointer(
                              child: Container(
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(18),
                                  border: Border.all(
                                    color: AppSurfacePalette.of(context).border,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 14),
                child: _glassCard(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    children: [
                      Wrap(
                        spacing: 10,
                        runSpacing: 10,
                        children: [
                          OotdSecondaryButton(
                            icon: Icons.rotate_left,
                            text: 'Vľavo',
                            onPressed: (_saving || _isCropping)
                                ? null
                                : () => setState(
                                    () =>
                                        _quarterTurns = (_quarterTurns + 3) % 4,
                                  ),
                          ),
                          OotdSecondaryButton(
                            icon: Icons.rotate_right,
                            text: 'Vpravo',
                            onPressed: (_saving || _isCropping)
                                ? null
                                : () => setState(
                                    () =>
                                        _quarterTurns = (_quarterTurns + 1) % 4,
                                  ),
                          ),
                          OotdSecondaryButton(
                            icon: _isCropping ? Icons.close : Icons.crop,
                            text: _isCropping ? 'Zrušiť orez' : 'Orezať',
                            active: _isCropping,
                            onPressed: _saving
                                ? null
                                : () async {
                                    if (_isCropping) {
                                      await _exitCropMode();
                                    } else {
                                      await _enterCropMode();
                                    }
                                  },
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      if (!widget.componentMode && !_isCropping) ...[
                        SizedBox(
                          width: double.infinity,
                          child: OotdSecondaryButton(
                            icon: Icons.interests_rounded,
                            text: 'Pridávam set / súpravu',
                            onPressed: _saving
                                ? null
                                : () => Navigator.pop(
                                    context,
                                    AddClothingScreen._switchToSetResult,
                                  ),
                          ),
                        ),
                        const SizedBox(height: 10),
                      ],
                      SizedBox(
                        width: double.infinity,
                        child: OotdPrimaryButton(
                          text: _saving ? 'Pripravujem…' : 'Pokračovať',
                          isLoading: _saving,
                          onPressed: _saving ? null : _confirm,
                          showTrailingArrow: true,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _AddClothingEntryPoint extends StatelessWidget {
  final File localFile;
  final bool returnItemId;
  final VoidCallback? onAnalyzerRequest;
  const _AddClothingEntryPoint({
    required this.localFile,
    required this.returnItemId,
    this.onAnalyzerRequest,
  });

  @override
  Widget build(BuildContext context) {
    return AddClothingScreenHost(
      localFile: localFile,
      returnItemId: returnItemId,
      onAnalyzerRequest: onAnalyzerRequest,
    );
  }
}

class AddClothingScreenHost extends StatefulWidget {
  final File localFile;
  final bool returnItemId;
  final VoidCallback? onAnalyzerRequest;
  const AddClothingScreenHost({
    super.key,
    required this.localFile,
    this.returnItemId = false,
    this.onAnalyzerRequest,
  });

  @override
  State<AddClothingScreenHost> createState() => _AddClothingScreenHostState();
}

class _AddClothingScreenHostState extends State<AddClothingScreenHost> {
  @override
  Widget build(BuildContext context) {
    return AddClothingScreen(
      initialData: {'_localFilePath': widget.localFile.path},
      imageUrl: null,
      isEditing: false,
      returnItemId: widget.returnItemId,
      onAnalyzerRequest: widget.onAnalyzerRequest,
    );
  }
}

class _AddClothingScreenState extends State<AddClothingScreen> {
  bool _isUnknownBrandValue(String value) {
    final normalized = _norm(value);
    return normalized == 'unknown' ||
        normalized == 'unknown brand' ||
        normalized == 'unknown_brand' ||
        normalized == 'unknownbrand' ||
        normalized == 'no brand' ||
        normalized == 'n/a' ||
        normalized == 'none' ||
        normalized == 'null' ||
        normalized == 'nezname' ||
        normalized == 'neznama' ||
        normalized == 'neznama znacka';
  }

  String _recognizedBrandOrEmpty(dynamic value) {
    final brand = (value ?? '').toString().trim();
    if (brand.isEmpty || _isUnknownBrandValue(brand)) return '';
    return brand;
  }

  List<String> _sanitizeSeasons(List<String> input) {
    final set = input.toSet();
    const four = {'jar', 'leto', 'jeseň', 'zima'};

    if (set.contains('celoročne')) return ['celoročne'];
    if (set.containsAll(four)) return ['celoročne'];

    return allowedSeasons.where((s) => set.contains(s)).toList();
  }

  final _auth = FirebaseAuth.instance;
  final _firestore = FirebaseFirestore.instance;
  final _storage = FirebaseStorage.instance;
  bool _isSavingQuestionnaire = false;

  final TextEditingController _nameController = TextEditingController();
  final TextEditingController _brandController = TextEditingController();

  File? _localImageFile;
  String? _uploadedImageUrl;
  bool _productLinkPreviewFailed = false;
  String? _uploadedStoragePath;
  String? _sourceUrl;
  bool _fromProductLink = false;
  bool _linkAnalysisPartial = false;

  String? _selectedMainGroupKey;
  String? _selectedCategoryKey;
  String? _selectedSubCategoryKey;
  String? _selectedLayerRole;
  String? _aiStylingLayerRole;
  int? _aiWarmthLevel;

  /// KB [ClothingKbItem.skName] when [ClothingKnowledgeBase.resolveClothingType] matched.
  String? _kbTypeDisplayName;

  List<String> _selectedColors = [];
  List<String> _selectedBaseColors = [];
  List<String> _selectedColorHex = [];
  List<String> _selectedStyles = [];
  List<String> _selectedPatterns = [];
  List<String> _selectedSeasons = [];
  Map<String, dynamic> _hiddenAiMetadata = {};
  String? _baselineSubCategoryKey;
  List<String> _baselineDisplayColors = const [];

  static const List<String> _hiddenAiFieldKeys = [
    'canonical_type',
    'type',
    'type_pretty',
    'primary_type',
    'secondary_type',
    'layer_role',
    'warmth_level',
    'confidence',
    'fit',
    'formality',
    'vibe',
    'logo_prominence',
    'occasion_fit',
    'material_feel',
    'visual_description',
    'visualStylingDescriptionV1',
    'visual_identity',
    'identity_confidence',
    'debug_reason',
  ];

  bool _isAiLoading = false;
  final AddClothingV2SaveCoordinator _v2SaveCoordinator =
      AddClothingV2SaveCoordinator();
  bool _aiCompleted = false;
  bool _aiFailed = false;
  String? _productLinkOriginalImageUrl;
  String? _productLinkCleanImageUrl;
  String? _productLinkSeedImageUrl;
  bool _productLinkPersonDetected = false;
  String? _productLinkPageTitle;
  bool _productLinkOwnedImageReady = false;

  /// `_aiCompleted` remains a form-ready gate, not proof of Wardrobe V2 analysis.
  List<String> get _progressSteps =>
      _fromProductLink &&
          _localImageFile == null &&
          !ClothingAnalyzerPipeline.isOwnedAnalyzerStoragePath(
            _uploadedStoragePath,
          )
      ? const [
          'Načítavam stránku',
          'Hľadám názov a značku',
          'Hľadám obrázok',
          'Pripravujem obrázok',
          'Otváram formulár',
        ]
      : const [
          'Analyzujem obrázok',
          'Rozpoznávam typ kúsku',
          'Zaraďujem do kategórie',
          'Kontrolujem farbu a typ',
          'Pripravujem formulár',
        ];

  bool get _hasOwnedAnalyzerSource =>
      ClothingAnalyzerPipeline.isOwnedAnalyzerStoragePath(_uploadedStoragePath);

  final List<bool> _done = [false, false, false, false, false];
  int _activeStepIndex = 0;

  Timer? _uxTimer;
  final int _uxIntervalMs = 2000;
  final int _maxFakeDoneIndex = 3;

  List<String> _brandOptions = [];
  bool _brandsLoaded = false;

  static const List<String> _seedBrands = [
    'Adidas',
    'Nike',
    'Puma',
    'Reebok',
    'New Balance',
    'Asics',
    'Converse',
    'Vans',
    'Fila',
    'Under Armour',
    'The North Face',
    'Columbia',
    'Salomon',
    'HI-TEC',
    'Helly Hansen',
    'Jack Wolfskin',
    'Mammut',
    'Patagonia',
    'Quechua',
    'Decathlon',
    'Carhartt',
    'Levi\'s',
    'Wrangler',
    'Diesel',
    'Tommy Hilfiger',
    'Calvin Klein',
    'Hugo Boss',
    'Ralph Lauren',
    'Lacoste',
    'Guess',
    'Armani',
    'Zara',
    'H&M',
    'Bershka',
    'Pull&Bear',
    'Stradivarius',
    'Mango',
    'Reserved',
    'Sinsay',
    'C&A',
    'Uniqlo',
    'Massimo Dutti',
    'COS',
    'GAP',
    'Abercrombie & Fitch',
    'Superdry',
    'Timberland',
    'Dr. Martens',
    'Clarks',
    'Ecco',
    'Geox',
    'Crocs',
    'Birkenstock',
  ];

  @override
  void initState() {
    super.initState();

    final path = (widget.initialData?['_localFilePath'] ?? '').toString();
    if (!widget.isEditing && path.isNotEmpty) {
      _localImageFile = File(path);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _fillWithAi();
      });
    }

    if (!widget.isEditing &&
        widget.initialData?['_analyzeLinkOnLoad'] == true) {
      _fromProductLink = true;
      _isAiLoading = true;
      _aiCompleted = false;
      _aiFailed = false;
      final pendingUrl = (widget.initialData?['_pendingLinkUrl'] ?? '')
          .toString()
          .trim();
      if (pendingUrl.isNotEmpty) _sourceUrl = pendingUrl;

      final prefetchedImage =
          (widget.initialProductImageUrl ??
                  widget.initialData?['productImageUrl'] ??
                  widget.initialData?['imageUrl'] ??
                  widget.imageUrl ??
                  '')
              .toString()
              .trim();
      if (prefetchedImage.isNotEmpty) {
        _uploadedImageUrl = prefetchedImage;
      }

      final prefetchedBrand = _recognizedBrandOrEmpty(
        widget.initialData?['brand'],
      );
      if (prefetchedBrand.isNotEmpty) {
        _brandController.text = prefetchedBrand;
      }

      WidgetsBinding.instance.addPostFrameCallback((_) {
        _fillWithProductLinkAi();
      });
    } else if (!widget.isEditing &&
        widget.initialData?['_fromProductLink'] == true) {
      _applyProductLinkInitialData(widget.initialData!);
      if (widget.initialData?['_linkLoadFailed'] == true) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Produkt sa nepodarilo načítať automaticky. Údaje môžeš vyplniť ručne.',
              ),
            ),
          );
        });
      } else if (_linkAnalysisPartial) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Niektoré údaje sa nepodarilo vyplniť automaticky.',
              ),
            ),
          );
        });
      }
    }

    if (widget.isEditing && widget.initialData != null) {
      final d = widget.initialData!;
      _loadHiddenAiMetadataFromDoc(d);
      final prepopulation = WardrobeV2EditPrepopulation.fromDocument(d);
      final editCanonical = prepopulation.canonicalType;
      final editKb = ClothingKnowledgeBase.resolveClothingType(
        canonicalType: editCanonical,
        type: (_hiddenAiMetadata['type'] ?? d['type'] ?? '').toString(),
        typePretty: (_hiddenAiMetadata['type_pretty'] ?? d['type_pretty'] ?? '')
            .toString(),
        primaryType:
            (_hiddenAiMetadata['primary_type'] ?? d['primary_type'] ?? '')
                .toString(),
      );
      if (editKb != null) {
        _kbTypeDisplayName = editKb.skName;
      }
      _brandController.text = _recognizedBrandOrEmpty(prepopulation.brand);

      final mainGroupValue = (prepopulation.mainCategory ?? '').toString();
      _selectedMainGroupKey = mainGroupValue.isEmpty ? null : mainGroupValue;

      final cat = (prepopulation.category ?? '').toString();
      final sub = (prepopulation.subcategory ?? '').toString();

      _selectedCategoryKey = cat.isEmpty ? null : cat;
      _selectedSubCategoryKey = sub.isEmpty ? null : sub;
      _selectedLayerRole = editKb?.layerRole;
      _aiStylingLayerRole = editKb?.layerRole;
      _aiWarmthLevel = prepopulation.warmth?.clamp(1, 10);

      _selectedColors = List<String>.from(prepopulation.displayColors);
      _selectedBaseColors = _toStringList(d['baseColors']);
      _selectedColorHex = _toStringList(d['colorHex']);
      if (_selectedBaseColors.isEmpty && _selectedColors.isNotEmpty) {
        _syncColorDerivatives();
      }
      _selectedStyles = List<String>.from(prepopulation.styles);
      _selectedPatterns = List<String>.from(prepopulation.patterns);
      if (_selectedPatterns.length > 1)
        _selectedPatterns = [_selectedPatterns.first];

      final loadedSeasons = prepopulation.seasons;
      _selectedSeasons = _sanitizeSeasons(loadedSeasons);

      _uploadedImageUrl = getBestWardrobeImageUrlOrNull(d) ?? widget.imageUrl;
      _uploadedStoragePath = (d['storagePath'] ?? '').toString().isEmpty
          ? null
          : (d['storagePath'] ?? '').toString();
      final editSourceUrl = (d['sourceUrl'] ?? '').toString().trim();
      if (editSourceUrl.isNotEmpty) _sourceUrl = editSourceUrl;
      _aiCompleted = true;
      _refreshAutoName();
      final storedName = prepopulation.name;
      if (storedName.isNotEmpty) _nameController.text = storedName;
      _baselineSubCategoryKey = _selectedSubCategoryKey;
      _baselineDisplayColors = List<String>.from(_selectedColors);
      debugPrint(
        '[ADD_CLOTHING_EDIT_V2_LOAD] canonical=$editCanonical '
        'main=${_selectedMainGroupKey ?? ''} category=${_selectedCategoryKey ?? ''} '
        'subcategory=${_selectedSubCategoryKey ?? ''} colors=$_selectedColors '
        'warmth=${_aiWarmthLevel ?? ''} v2Keys=${d.keys.where((key) => const <String>{'canonicalType', 'uiProjection', 'colorProfile', 'warmth', 'ontologyVersion'}.contains(key)).join(',')}',
      );
    }

    _loadBrandSuggestions();
  }

  @override
  void dispose() {
    _uxTimer?.cancel();
    _nameController.dispose();
    _brandController.dispose();
    super.dispose();
  }

  List<String> _toStringList(dynamic v) {
    if (v == null) return [];
    if (v is List) return v.map((e) => e.toString()).toList();

    if (v is String) {
      final s = v.trim();
      if (s.isEmpty) return [];
      return [s];
    }

    return [];
  }

  Map<String, dynamic>? _wardrobeV2PayloadFromExistingDoc(
    Map<String, dynamic> d,
  ) {
    if (d['canonicalType'] == null) return null;
    return WardrobeV2EditPersistence.authoritativePayloadFromDocument(d);
  }

  void _loadHiddenAiMetadataFromDoc(Map<String, dynamic> d) {
    final hidden = <String, dynamic>{};
    for (final key in _hiddenAiFieldKeys) {
      final v = d[key];
      if (v == null) continue;
      if (v is String && v.trim().isEmpty) continue;
      if (v is List && v.isEmpty) continue;
      hidden[key] = v;
    }
    final v2 = _wardrobeV2PayloadFromExistingDoc(d);
    if (v2 != null) hidden['wardrobeV2'] = v2;
    _hiddenAiMetadata = hidden;
  }

  Map<String, dynamic> _hiddenAiFieldsForSave() {
    final out = Map<String, dynamic>.from(_hiddenAiMetadata);
    if (_selectedStyles.isNotEmpty) out['styles'] = _selectedStyles;
    if (_selectedPatterns.isNotEmpty) out['patterns'] = _selectedPatterns;
    final seasons = _sanitizeSeasons(_selectedSeasons);
    if (seasons.isNotEmpty) {
      out['seasons'] = seasons;
    } else if (!out.containsKey('seasons')) {
      out['seasons'] = ['celoročne'];
    }
    if (_aiStylingLayerRole != null && _aiStylingLayerRole!.isNotEmpty) {
      out['layer_role'] = _aiStylingLayerRole;
    }
    if (_aiWarmthLevel != null) out['warmth_level'] = _aiWarmthLevel;
    return out;
  }

  void _applyProductLinkInitialData(
    Map<String, dynamic> d, {
    bool markAiComplete = true,
  }) {
    _fromProductLink = true;
    _linkAnalysisPartial =
        d['_linkPartial'] == true || d['_linkMissingImage'] == true;
    // PL-1: product-page metadata is enrichment only. Never take clothing
    // identity, colors, or hidden analyzer fields from this map.
    _productLinkPersonDetected = false;

    final sourceUrl = (d['sourceUrl'] ?? '').toString().trim();
    if (sourceUrl.isNotEmpty) _sourceUrl = sourceUrl;

    final brand = _recognizedBrandOrEmpty(d['brand']);
    if (brand.isNotEmpty && _brandController.text.trim().isEmpty) {
      _brandController.text = brand;
    }

    final pageTitle = (d['name'] ?? '').toString().trim();
    if (pageTitle.isNotEmpty) {
      _productLinkPageTitle = pageTitle;
      if (_nameController.text.trim().isEmpty) {
        _nameController.text = pageTitle;
      }
    }

    _applyProductLinkImageFields(d);
    _refreshAutoName();

    if (markAiComplete) {
      // Form-ready after metadata discovery. Does not mean wardrobeV2 exists.
      _aiCompleted = true;
      _aiFailed = false;
      _isAiLoading = false;
    }
    debugPrint(
      '[ADD_CLOTHING_LINK] metadata prefill brand=${brand.isNotEmpty} '
      'title=${pageTitle.isNotEmpty} image=${_uploadedImageUrl != null} '
      'partial=$_linkAnalysisPartial',
    );
  }

  Future<void> _ensureMinLinkAnalyzingDuration(DateTime started) async {
    const minMs = 3200;
    final elapsed = DateTime.now().difference(started).inMilliseconds;
    if (elapsed < minMs) {
      await Future.delayed(Duration(milliseconds: minMs - elapsed));
    }
  }

  void _applyProductLinkImageFields(Map<String, dynamic> d) {
    final original = (d['originalImageUrl'] ?? '').toString().trim();
    final clean = (d['cleanImageUrl'] ?? '').toString().trim();
    final product = (d['productImageUrl'] ?? d['imageUrl'] ?? '')
        .toString()
        .trim();
    var display = getBestWardrobeImageUrl(d);
    if (display.isEmpty) {
      display = clean.isNotEmpty
          ? clean
          : (product.isNotEmpty ? product : original);
    }

    if (!isValidProductLinkImageUrl(display)) {
      final fromMap = resolveProductLinkImageUrl(
        ProductLinkAnalysis(
          sourceUrl: (d['sourceUrl'] ?? _sourceUrl ?? '').toString(),
          name: (d['name'] ?? '').toString(),
          brand: (d['brand'] ?? '').toString(),
          imageUrl: product.isNotEmpty ? product : null,
          productImageUrl: product.isNotEmpty ? product : null,
          originalImageUrl: original.isNotEmpty ? original : null,
          cleanImageUrl: clean.isNotEmpty ? clean : null,
        ),
      );
      if (fromMap != null) display = fromMap;
    }

    if (original.isNotEmpty) _productLinkOriginalImageUrl = original;
    if (clean.isNotEmpty) _productLinkCleanImageUrl = clean;

    if (display.isNotEmpty && isValidProductLinkImageUrl(display)) {
      _uploadedImageUrl = display;
      _productLinkSeedImageUrl ??= display;
    }
  }

  void _applyProductLinkRemotePreview(String? url) {
    if (url != null && url.isNotEmpty && isValidProductLinkImageUrl(url)) {
      _productLinkPreviewFailed = false;
      _uploadedImageUrl = url;
      _productLinkOriginalImageUrl = url;
      _productLinkSeedImageUrl = url;
    } else {
      _productLinkPreviewFailed = false;
      _uploadedImageUrl = null;
      _productLinkOriginalImageUrl = null;
    }
  }

  Future<void> _showProductLinkMetadataFailure({
    required bool callableNotFound,
  }) async {
    if (!mounted) return;
    setState(() {
      _aiCompleted = false;
      _aiFailed = true;
      _isAiLoading = false;
      _linkAnalysisPartial = true;
    });
    _stopProgressTimers();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          callableNotFound
              ? 'Načítanie údajov z odkazu zatiaľ nie je dostupné.'
              : 'Údaje z odkazu sa nepodarilo načítať. Skús znova.',
        ),
      ),
    );
  }

  Future<void> _fillWithProductLinkAi() async {
    if (_isAiLoading == false && _aiCompleted) return;

    if (_hasOwnedAnalyzerSource) {
      await _fillWithAi();
      return;
    }

    final url = canonicalProductLinkUrl(
      (_sourceUrl ?? widget.initialData?['_pendingLinkUrl'] ?? '')
          .toString()
          .trim(),
    );
    if (url.isEmpty) {
      if (!mounted) return;
      setState(() {
        _aiFailed = true;
        _isAiLoading = false;
        _aiCompleted = false;
      });
      return;
    }

    if (!_isAiLoading) {
      setState(() {
        _isAiLoading = true;
        _aiFailed = false;
        _aiCompleted = false;
        _productLinkOwnedImageReady = false;
        _uploadedStoragePath = null;
      });
    }

    _sourceUrl = url;
    _resetProgress();
    _reachMilestone(0);
    final started = DateTime.now();

    ProductLinkAnalysis? sourcePage;

    try {
      sourcePage = await fetchProductLinkSourcePage(url);
      final previewImage = sourcePage == null
          ? null
          : resolveProductLinkImageUrl(sourcePage);
      if (previewImage != null &&
          previewImage.isNotEmpty &&
          isValidProductLinkImageUrl(previewImage) &&
          mounted) {
        setState(() => _applyProductLinkRemotePreview(previewImage));
      } else if (mounted) {
        setState(() => _applyProductLinkRemotePreview(null));
      }
    } on ProductLinkSourcePageException catch (e) {
      debugPrint('[ADD_LINK_FLOW][source_page_preview_error] $e');
      await _ensureMinLinkAnalyzingDuration(started);
      await _showProductLinkMetadataFailure(
        callableNotFound: e.kind == ProductLinkSourcePageError.callableNotFound,
      );
      return;
    } catch (e) {
      debugPrint('[ADD_LINK_FLOW][source_page_preview_error] $e');
      await _ensureMinLinkAnalyzingDuration(started);
      await _showProductLinkMetadataFailure(callableNotFound: false);
      return;
    }

    try {
      final outcome = await analyzeProductLinkForForm(
        url,
        skipMetadataFetch: sourcePage != null,
        prefetchedMetadata: sourcePage,
      );

      if (outcome.callableNotFound || outcome.fetchFailed) {
        await _ensureMinLinkAnalyzingDuration(started);
        await _showProductLinkMetadataFailure(
          callableNotFound: outcome.callableNotFound,
        );
        return;
      }

      var analysis = outcome.analysis;
      var resolvedPreview = resolveProductLinkImageUrl(analysis);
      if (resolvedPreview != null &&
          resolvedPreview.isNotEmpty &&
          isValidProductLinkImageUrl(resolvedPreview) &&
          mounted) {
        setState(() => _applyProductLinkRemotePreview(resolvedPreview));
      }

      await _ensureMinLinkAnalyzingDuration(started);

      if (!mounted) return;

      final hasImage =
          _uploadedImageUrl != null &&
          isValidProductLinkImageUrl(_uploadedImageUrl);

      if (!hasImage) {
        debugPrint('[ADD_LINK_FLOW][source_page_retry]');
        try {
          final retry = await fetchProductLinkSourcePage(url);
          final retryImg = retry == null
              ? null
              : resolveProductLinkImageUrl(retry);
          if (retry != null &&
              retryImg != null &&
              retryImg.isNotEmpty &&
              isValidProductLinkImageUrl(retryImg) &&
              mounted) {
            setState(() => _applyProductLinkRemotePreview(retryImg));
            analysis = retry;
            resolvedPreview = retryImg;
          }
        } catch (e) {
          debugPrint('[ADD_LINK_FLOW][source_page_retry_error] $e');
        }
      }

      _reachMilestone(2);

      final formImage =
          resolvedPreview ??
          resolveProductLinkImageUrl(analysis) ??
          _uploadedImageUrl;
      if (mounted) {
        setState(() => _applyProductLinkRemotePreview(formImage));
      }

      setState(() {
        _applyProductLinkInitialData(
          analysis.toInitialData(),
          markAiComplete: false,
        );
        if (_uploadedImageUrl != null) {
          _applyProductLinkImageFields(analysis.toInitialData());
        }
      });

      final seed =
          _productLinkSeedImageUrl ??
          resolveProductLinkImageUrl(analysis) ??
          formImage;
      if (seed != null && isValidProductLinkImageUrl(seed)) {
        _reachMilestone(3);
        await _handoffProductLinkOwnedImage(sourceUrl: url, seedImageUrl: seed);
      } else {
        _reachMilestone(3);
      }

      if (!mounted) return;
      if (_hasOwnedAnalyzerSource) {
        final user = _auth.currentUser;
        if (user == null) {
          await _showProductLinkMetadataFailure(callableNotFound: false);
          return;
        }
        _resetProgress();
        try {
          await _analyzeOwnedWardrobeImage(
            user: user,
            imageUrl: (_uploadedImageUrl ?? '').trim(),
          );
          if (!mounted) return;
          if (_linkAnalysisPartial) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Niektoré údaje z odkazu sa nepodarilo vyplniť.'),
              ),
            );
          }
        } on TimeoutException {
          _handleOwnedAnalyzerFailure();
        } catch (e) {
          debugPrint('[ADD_LINK_FLOW][analyzer_failed] $e');
          _handleOwnedAnalyzerFailure();
        }
        return;
      }

      await Future.delayed(const Duration(milliseconds: 400));

      if (!mounted) return;
      debugPrint('[ADD_LINK_FLOW][open_form]');
      setState(() {
        _aiCompleted = true;
        _aiFailed = false;
        _isAiLoading = false;
      });
      _reachMilestone(4);
      _stopProgressTimers();

      if (analysis.missingImage ||
          seed == null ||
          !isValidProductLinkImageUrl(seed)) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Nepodarilo sa nájsť obrázok produktu. Môžeš použiť fotku z galérie alebo fotoaparátu.',
            ),
          ),
        );
      } else if (_linkAnalysisPartial) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Niektoré údaje z odkazu sa nepodarilo vyplniť.'),
          ),
        );
      }
    } catch (e) {
      debugPrint('[ADD_LINK_FLOW][metadata_failed] $e');
      await _ensureMinLinkAnalyzingDuration(started);
      await _showProductLinkMetadataFailure(callableNotFound: false);
    }
  }

  Future<void> _handoffProductLinkOwnedImage({
    required String sourceUrl,
    required String seedImageUrl,
  }) async {
    final user = _auth.currentUser;
    if (user == null) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Musíš byť prihlásený.')));
      return;
    }

    try {
      final owned = await productLinkOwnedImageHandoff.run(
        uid: user.uid,
        sourceUrl: sourceUrl,
        seedImageUrl: seedImageUrl,
      );
      if (!mounted) return;
      debugPrint('[ADD_LINK_FLOW][owned_image] path=${owned.storagePath}');
      setState(() {
        _sourceUrl = owned.sourceUrl;
        _productLinkSeedImageUrl = owned.seedImageUrl;
        _productLinkOriginalImageUrl = owned.seedImageUrl;
        _uploadedStoragePath = owned.storagePath;
        _uploadedImageUrl = owned.ownedImageUrl;
        _productLinkOwnedImageReady = true;
        _productLinkPreviewFailed = false;
      });
    } on ProductLinkImageHandoffException catch (e) {
      debugPrint('[ADD_LINK_FLOW][owned_image_failed] $e');
      if (!mounted) return;
      setState(() {
        _productLinkOwnedImageReady = false;
        _uploadedStoragePath = null;
        _applyProductLinkRemotePreview(seedImageUrl);
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(productLinkImageHandoffUserMessage(e.kind))),
      );
    } catch (e) {
      debugPrint('[ADD_LINK_FLOW][owned_image_failed] $e');
      if (!mounted) return;
      setState(() {
        _productLinkOwnedImageReady = false;
        _uploadedStoragePath = null;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            productLinkImageHandoffUserMessage(
              ProductLinkImageHandoffError.uploadFailed,
            ),
          ),
        ),
      );
    }
  }

  Future<void> _retryProductLinkOwnedImage() async {
    final seed =
        (_productLinkSeedImageUrl ?? _productLinkOriginalImageUrl ?? '').trim();
    final source = (_sourceUrl ?? '').trim();
    if (seed.isEmpty || source.isEmpty || _isAiLoading) return;
    setState(() => _isAiLoading = true);
    await _handoffProductLinkOwnedImage(sourceUrl: source, seedImageUrl: seed);
    if (!mounted) return;
    setState(() => _isAiLoading = false);
  }

  Future<void> _pickPhotoForProductLinkFallback() async {
    if (_isAiLoading) return;
    final choice = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppSurfacePalette.of(context).surface,
      builder: (sheetCtx) {
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                leading: Icon(
                  Icons.photo_camera_outlined,
                  color: AppSurfacePalette.of(context).scrimInk,
                ),
                title: Text(
                  'Odfotiť',
                  style: TextStyle(
                    color: AppSurfacePalette.of(context).scrimInk,
                  ),
                ),
                onTap: () => Navigator.pop(sheetCtx, 'camera'),
              ),
              ListTile(
                leading: Icon(
                  Icons.photo_library_outlined,
                  color: AppSurfacePalette.of(context).scrimInk,
                ),
                title: Text(
                  'Vybrať z galérie',
                  style: TextStyle(
                    color: AppSurfacePalette.of(context).scrimInk,
                  ),
                ),
                onTap: () => Navigator.pop(sheetCtx, 'gallery'),
              ),
            ],
          ),
        );
      },
    );
    if (choice == null || !mounted) return;

    File? pickedFile;
    if (choice == 'camera') {
      final x = await ImagePicker().pickImage(
        source: ImageSource.camera,
        imageQuality: 90,
      );
      if (x == null) return;
      pickedFile = File(x.path);
    } else if (choice == 'gallery') {
      final result = await FilePicker.platform.pickFiles(
        type: FileType.image,
        allowMultiple: false,
        withData: false,
        dialogTitle: 'Vyber fotku',
        allowCompression: false,
        compressionQuality: 0,
      );
      final path = result?.files.single.path;
      if (path == null || path.isEmpty) return;
      pickedFile = File(path);
    }
    if (pickedFile == null) return;

    pickedFile = await storeAddClothingImageInternally(
      pickedFile,
      stage: 'product_link_fallback',
    );
    if (!mounted) return;
    setState(() {
      _localImageFile = pickedFile;
      _uploadedImageUrl = null;
      _uploadedStoragePath = null;
      _productLinkOwnedImageReady = false;
      _aiCompleted = false;
      _aiFailed = false;
    });
    await _fillWithAi();
  }

  Future<void> _loadBrandSuggestions() async {
    final user = _auth.currentUser;
    final base = <String>{..._seedBrands, ...premiumBrands};

    if (user == null) {
      setState(() {
        _brandOptions = base.toList()..sort();
        _brandsLoaded = true;
      });
      return;
    }

    try {
      final docRef = _firestore
          .collection('users')
          .doc(user.uid)
          .collection('meta')
          .doc('brand_suggestions');

      final snap = await docRef.get();
      final data = snap.data();
      final dynamic arr = data?['brands'];

      final fromDb = <String>[];
      if (arr is List) {
        for (final x in arr) {
          final s = x.toString().trim();
          if (s.isNotEmpty) fromDb.add(s);
        }
      }

      final all = <String>{...base, ...fromDb};
      final list = all.toList()..sort();

      if (!mounted) return;
      setState(() {
        _brandOptions = list;
        _brandsLoaded = true;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _brandOptions = base.toList()..sort();
        _brandsLoaded = true;
      });
    }
  }

  Future<void> _saveBrandSuggestion(String brandRaw) async {
    final user = _auth.currentUser;
    final brand = brandRaw.trim();
    if (brand.isEmpty) return;
    if (_isUnknownBrandValue(brand)) return;

    if (!_brandOptions
        .map((e) => e.toLowerCase())
        .contains(brand.toLowerCase())) {
      setState(() {
        _brandOptions = [..._brandOptions, brand]..sort();
      });
    }

    if (user == null) return;

    try {
      final docRef = _firestore
          .collection('users')
          .doc(user.uid)
          .collection('meta')
          .doc('brand_suggestions');

      await docRef.set({
        'brands': FieldValue.arrayUnion([brand]),
        'updatedAt': FieldValue.serverTimestamp(),
      }, SetOptions(merge: true));
    } catch (_) {}
  }

  void _resetProgress() {
    for (int i = 0; i < _done.length; i++) {
      _done[i] = false;
    }
    _activeStepIndex = 0;

    _uxTimer?.cancel();
    _uxTimer = Timer.periodic(Duration(milliseconds: _uxIntervalMs), (_) {
      if (!mounted) return;
      if (!_isAiLoading) return;

      setState(() {
        if (_activeStepIndex <= _maxFakeDoneIndex) {
          _done[_activeStepIndex] = true;
          _activeStepIndex = (_activeStepIndex + 1).clamp(
            0,
            _progressSteps.length - 1,
          );
        }
      });
    });
  }

  void _stopProgressTimers() {
    _uxTimer?.cancel();
    _uxTimer = null;
  }

  void _reachMilestone(int index) {
    if (!mounted) return;
    setState(() {
      _done[index] = true;
      if (_activeStepIndex <= index && index < _progressSteps.length - 1) {
        _activeStepIndex = index + 1;
      }
    });
  }

  String? _directCatalogStoragePath;

  Future<String?> _ensureImageUrl() async {
    if (_hasOwnedAnalyzerSource &&
        _uploadedImageUrl != null &&
        _uploadedImageUrl!.isNotEmpty) {
      return _uploadedImageUrl;
    }

    final user = _auth.currentUser;
    if (user == null) return null;
    if (_localImageFile == null) return null;

    final fileName = '${DateTime.now().millisecondsSinceEpoch}.jpg';
    final storagePath = 'wardrobe/${user.uid}/$fileName';
    final ref = _storage.ref().child(storagePath);

    try {
      final rawBytes = await _localImageFile!.readAsBytes();

      final uploadBytes =
          await compute<Map<String, dynamic>, Uint8List>(prepareJpgForUpload, {
            'bytes': rawBytes,
            'maxSide': kAddClothingUploadMaxSide,
            'quality': kAddClothingUploadJpegQuality,
          });

      final directCatalog =
          _useDirectCatalogUploads && !widget.isEditing && !_fromProductLink;
      final metadata = SettableMetadata(
        contentType: 'image/jpeg',
        customMetadata: directCatalog
            ? {'catalogUploadMode': _catalogUploadMode}
            : null,
      );

      final task = await ref
          .putData(uploadBytes, metadata)
          .timeout(const Duration(seconds: 25));

      final url = await task.ref.getDownloadURL().timeout(
        const Duration(seconds: 15),
      );

      setState(() {
        _uploadedImageUrl = url;
        _uploadedStoragePath = storagePath;
        _directCatalogStoragePath = directCatalog ? storagePath : null;
      });

      return url;
    } on TimeoutException {
      throw Exception(
        'Upload trvá príliš dlho (timeout). Skontroluj internet a skús znova.',
      );
    } on FirebaseException catch (e) {
      throw Exception(
        'Upload do Storage zlyhal: ${e.code} – ${e.message ?? ''}',
      );
    } catch (e) {
      throw Exception('Upload do Storage zlyhal: $e');
    }
  }

  String _norm(String s) {
    var out = s.toLowerCase().trim();

    const repl = {
      'á': 'a',
      'ä': 'a',
      'č': 'c',
      'ď': 'd',
      'é': 'e',
      'ě': 'e',
      'í': 'i',
      'ĺ': 'l',
      'ľ': 'l',
      'ň': 'n',
      'ó': 'o',
      'ô': 'o',
      'ŕ': 'r',
      'ř': 'r',
      'š': 's',
      'ť': 't',
      'ú': 'u',
      'ů': 'u',
      'ý': 'y',
      'ž': 'z',
    };

    final b = StringBuffer();

    for (final ch in out.split('')) {
      b.write(repl[ch] ?? ch);
    }

    out = b.toString();
    out = out.replaceAll(RegExp(r'\s+'), ' ');

    return out.trim();
  }

  List<String> _normalizeColorsList(List<String> input) =>
      ColorNamingService.instance.normalizeDisplayColors(input);

  List<String> _resolveBaseColors(List<String> displayColors) {
    final out = <String>[];
    for (final c in displayColors) {
      final m = ColorNamingService.instance.matchByName(c);
      if (m != null) out.add(m.baseColor);
    }
    return out;
  }

  List<String> _resolveColorHex(List<String> displayColors) {
    final out = <String>[];
    for (final c in displayColors) {
      final m = ColorNamingService.instance.matchByName(c);
      if (m != null) out.add(m.hex);
    }
    return out;
  }

  void _syncColorDerivatives() {
    if (_selectedColors.isEmpty) {
      _selectedBaseColors = [];
      _selectedColorHex = [];
      return;
    }
    _selectedBaseColors = _resolveBaseColors(_selectedColors);
    _selectedColorHex = _resolveColorHex(_selectedColors);
  }

  List<String> _dedupeKeepAllowed(List<String> input, List<String> allowed) {
    final allowedNorm = {for (final s in allowed) _norm(s): s};
    final seen = <String>{};
    final out = <String>[];

    for (final item in input) {
      final key = _norm(item);
      final allowedValue = allowedNorm[key];
      if (allowedValue == null) continue;
      if (seen.add(_norm(allowedValue))) {
        out.add(allowedValue);
      }
    }

    return out;
  }

  List<String> _applyStyleRules({
    required List<String> stylesFromAi,
    required String brand,
    required String subCategoryKey,
    required List<String> patterns,
  }) {
    final b = _norm(brand);
    final p = patterns.map(_norm).toList();

    final hasTextPattern = p.contains(_norm('textová potlač'));
    final hasGraphicPattern = p.contains(_norm('grafická potlač'));

    final isNikeFamily =
        b.contains('nike') ||
        b.contains('jordan') ||
        b.contains('adidas') ||
        b.contains('puma') ||
        b.contains('under armour') ||
        b.contains('reebok');

    List<String> out = [...stylesFromAi];

    if (subCategoryKey == 'sport_tricko' ||
        subCategoryKey == 'sport_mikina' ||
        subCategoryKey == 'sport_leginy' ||
        subCategoryKey == 'sport_sortky' ||
        subCategoryKey == 'sport_suprava' ||
        subCategoryKey == 'sport_podprsenka' ||
        subCategoryKey == 'obuv_treningova' ||
        subCategoryKey == 'obuv_turisticka') {
      out = ['sport'];
    } else if (subCategoryKey == 'bluzka' ||
        subCategoryKey == 'sako' ||
        subCategoryKey == 'nohavice_elegantne' ||
        subCategoryKey == 'lodicky' ||
        subCategoryKey == 'poltopanky') {
      out.add('elegant');
      out.add('smart casual');
    } else if (subCategoryKey == 'kosela_klasicka' ||
        subCategoryKey == 'kosela_oversize' ||
        subCategoryKey == 'kosela_flanelova') {
      out.add('casual');
      out.add('smart casual');
    } else if (subCategoryKey == 'mikina_klasicka' ||
        subCategoryKey == 'mikina_na_zips' ||
        subCategoryKey == 'mikina_s_kapucnou' ||
        subCategoryKey == 'mikina_oversize') {
      out.add('casual');
      if (subCategoryKey == 'mikina_s_kapucnou' ||
          subCategoryKey == 'mikina_oversize') {
        out.add('streetwear');
      }
    } else if (subCategoryKey == 'sveter_klasicky' ||
        subCategoryKey == 'sveter_rolak' ||
        subCategoryKey == 'sveter_kardigan' ||
        subCategoryKey == 'sveter_pleteny') {
      out.add('casual');
      out.add('smart casual');
    } else if (subCategoryKey == 'tricko' ||
        subCategoryKey == 'tricko_dlhy_rukav' ||
        subCategoryKey == 'tielko' ||
        subCategoryKey == 'top_basic' ||
        subCategoryKey == 'crop_top' ||
        subCategoryKey == 'polo_tricko' ||
        subCategoryKey == 'body' ||
        subCategoryKey == 'korzet_top' ||
        subCategoryKey == 'undershirt') {
      out.add('casual');

      if (subCategoryKey == 'crop_top' || subCategoryKey == 'korzet_top') {
        out.add('streetwear');
      }

      if ((subCategoryKey == 'tricko' ||
              subCategoryKey == 'tricko_dlhy_rukav' ||
              subCategoryKey == 'tielko') &&
          isNikeFamily &&
          (hasTextPattern || hasGraphicPattern)) {
        out.removeWhere((s) => _norm(s) == _norm('sport'));
        out.removeWhere((s) => _norm(s) == _norm('športový'));
        out.removeWhere((s) => _norm(s) == _norm('sportový'));
        out.add('casual');
        out.add('streetwear');
      }
    } else if (subCategoryKey == 'rifle' ||
        subCategoryKey == 'rifle_skinny' ||
        subCategoryKey == 'rifle_wide_leg' ||
        subCategoryKey == 'rifle_mom' ||
        subCategoryKey == 'nohavice_klasicke' ||
        subCategoryKey == 'nohavice_chino' ||
        subCategoryKey == 'nohavice_cargo' ||
        subCategoryKey == 'sortky' ||
        subCategoryKey == 'sukna' ||
        subCategoryKey == 'sukna_mini' ||
        subCategoryKey == 'sukna_midi' ||
        subCategoryKey == 'sukna_maxi') {
      out.add('casual');
    } else if (subCategoryKey == 'tenisky_fashion') {
      out.add('casual');
      out.add('streetwear');
    } else if (subCategoryKey == 'tenisky_sportove' ||
        subCategoryKey == 'tenisky_bezecke') {
      out = ['sport'];
    } else if (subCategoryKey == 'kabelka' ||
        subCategoryKey == 'taska_crossbody' ||
        subCategoryKey == 'kabelka_listova' ||
        subCategoryKey == 'hodinky' ||
        subCategoryKey == 'sperky') {
      out.add('casual');
    }

    if (out.isEmpty) {
      out.add('casual');
    }

    return _dedupeKeepAllowed(out, allowedStyles);
  }

  List<String> _applyPatternRules({
    required List<String> patternsFromAi,
    required String brand,
    required String prettyType,
    required String rawType,
    required String subCategoryKey,
  }) {
    final out = <String>[];

    final combined = _norm('$brand $prettyType $rawType');

    final hasTextHint =
        combined.contains('text') ||
        combined.contains('napis') ||
        combined.contains('nápis') ||
        combined.contains('letter') ||
        combined.contains('slogan');

    final hasGraphicHint =
        combined.contains('graphic') ||
        combined.contains('graf') ||
        combined.contains('logo') ||
        combined.contains('print') ||
        combined.contains('potlac') ||
        combined.contains('potlač');

    for (final p in patternsFromAi) {
      final mapped = _normalizePattern(p);
      if (mapped != null) out.add(mapped);
    }

    if (hasTextHint) {
      out.add('textová potlač');
    } else if (hasGraphicHint) {
      out.add('grafická potlač');
    }

    if (out.isEmpty &&
        (subCategoryKey == 'undershirt' ||
            subCategoryKey == 'tielko' ||
            subCategoryKey == 'top_basic' ||
            subCategoryKey == 'leginy' ||
            subCategoryKey == 'sport_leginy' ||
            subCategoryKey == 'nohavice_klasicke' ||
            subCategoryKey == 'rifle' ||
            subCategoryKey == 'tricko' ||
            subCategoryKey == 'tricko_dlhy_rukav')) {
      out.add('jednofarebné');
    }

    final deduped = _dedupeKeepAllowed(out, allowedPatterns);

    if (deduped.isEmpty) {
      return ['jednofarebné'];
    }

    if (deduped.contains('textová potlač')) return ['textová potlač'];
    if (deduped.contains('grafická potlač')) return ['grafická potlač'];
    if (deduped.contains('pruhované')) return ['pruhované'];
    if (deduped.contains('kockované')) return ['kockované'];
    if (deduped.contains('kamufláž')) return ['kamufláž'];

    return [deduped.first];
  }

  String? _normalizeStyle(String raw) {
    final v = _norm(raw);

    const map = {
      'basic': 'casual',
      'minimal': 'casual',
      'minimalist': 'casual',
      'everyday': 'casual',
      'everyday wear': 'casual',
      'casual': 'casual',
      'smart casual': 'smart casual',
      'smart-casual': 'smart casual',
      'business': 'business',
      'formal': 'formal',
      'sport': 'casual',
      'sporty': 'casual',
      'athletic': 'casual',
      'streetwear': 'streetwear',
      'street': 'streetwear',
      'elegant': 'elegantný',
    };

    final allowedMap = {for (final s in allowedStyles) _norm(s): s};

    final directAllowed = allowedMap[v];
    if (directAllowed != null) return directAllowed;

    final mapped = map[v];
    if (mapped != null) {
      final allowed2 = allowedMap[_norm(mapped)];
      if (allowed2 != null) return allowed2;

      if (v.contains('basic')) {
        final allowed2 = allowedMap[_norm('casual')];
        if (allowed2 != null) return allowed2;
      }
    }

    return null;
  }

  List<String> _normalizeStylesList(List<String> input) {
    final out = <String>[];
    for (final x in input) {
      final mapped = _normalizeStyle(x);
      if (mapped != null) out.add(mapped);
    }
    final seen = <String>{};
    return out.where((e) => seen.add(e)).toList();
  }

  String? _normalizePattern(String raw) {
    final v = _norm(raw);

    const map = {
      'plain': 'jednofarebné',
      'solid': 'jednofarebné',
      'no pattern': 'jednofarebné',
      'none': 'jednofarebné',
      'striped': 'pruhované',
      'stripes': 'pruhované',
      'stripe': 'pruhované',
      'plaid': 'kockované',
      'checkered': 'kockované',
      'checked': 'kockované',
      'tartan': 'kockované',
      'camo': 'kamufláž',
      'camouflage': 'kamufláž',
      'graphic': 'grafická potlač',
      'printed': 'grafická potlač',
      'print': 'grafická potlač',
      'logo': 'grafická potlač',
      'graficke': 'grafická potlač',
      'grafické': 'grafická potlač',
      'graficky': 'grafická potlač',
      'grafický': 'grafická potlač',
      'graficka': 'grafická potlač',
      'grafická': 'grafická potlač',
      'text': 'textová potlač',
      'lettering': 'textová potlač',
      'slogan': 'textová potlač',
    };

    final allowedMap = {for (final s in allowedPatterns) _norm(s): s};

    final direct = allowedMap[v];
    if (direct != null) return direct;

    final mapped = map[v];
    if (mapped != null) {
      final allowed = allowedMap[_norm(mapped)];
      if (allowed != null) return allowed;
    }

    if (v.contains('camo') || v.contains('camouflage')) {
      return allowedMap[_norm('kamufláž')];
    }
    if (v.contains('stripe')) {
      return allowedMap[_norm('pruhované')];
    }
    if (v.contains('plaid') || v.contains('check') || v.contains('tartan')) {
      return allowedMap[_norm('kockované')];
    }

    if (v.contains('text') || v.contains('letter') || v.contains('slogan')) {
      return allowedMap[_norm('textová potlač')];
    }
    if (v.contains('print') ||
        v.contains('graphic') ||
        v.contains('logo') ||
        v.contains('graf')) {
      return allowedMap[_norm('grafická potlač')];
    }

    return null;
  }

  bool _isPluralSubcategory(String subKey, String subLabelRaw) {
    final k = subKey.toLowerCase();
    final l = subLabelRaw.toLowerCase();

    return k.startsWith('nohavice_') ||
        k.startsWith('rifle') ||
        k.startsWith('sortky') ||
        k.startsWith('leginy') ||
        k.startsWith('tenisky_') ||
        k.startsWith('sandale') ||
        k.startsWith('cizmy_') ||
        k == 'gumaky' ||
        k == 'snehule' ||
        k == 'zabky' ||
        k == 'espadrilky' ||
        l.contains('nohavice') ||
        l.contains('tepláky') ||
        l.contains('rifle') ||
        l.contains('šortky') ||
        l.contains('legíny') ||
        l.contains('tenisky') ||
        l.contains('sandále') ||
        l.contains('čižmy') ||
        l.contains('gumáky') ||
        l.contains('snehule') ||
        l.contains('žabky') ||
        l.contains('espadrilky');
  }

  bool _isFeminineSubcategory(String subKey, String subLabelRaw) {
    final k = subKey.toLowerCase();
    final l = subLabelRaw.toLowerCase();

    return k.startsWith('mikina_') ||
        k.startsWith('bluzka') ||
        k.startsWith('kosela_') ||
        k.startsWith('bunda_') ||
        k == 'kabat' ||
        k == 'vesta' ||
        k == 'prsiplast' ||
        k == 'flisova_bunda' ||
        k.startsWith('sukna') ||
        k.startsWith('saty') ||
        k == 'ciapka' ||
        k == 'siltovka' ||
        k == 'kabelka' ||
        k == 'crossbody' ||
        k == 'totebag' ||
        k == 'listova_kabelka' ||
        l.contains('mikina') ||
        l.contains('blúzka') ||
        l.contains('košeľa') ||
        l.contains('bunda') ||
        l.contains('kabát') ||
        l.contains('vesta') ||
        l.contains('pršiplášť') ||
        l.contains('sukňa') ||
        l.contains('šaty') ||
        l.contains('čiapka') ||
        l.contains('šiltovka') ||
        l.contains('kabelka');
  }

  String _colorToAdjectiveForSubcategory(
    String color,
    String subKey,
    String subLabelRaw,
  ) {
    final c = color.trim();
    if (c.isEmpty) return c;

    if (_isPluralSubcategory(subKey, subLabelRaw)) {
      if (c.endsWith('á')) return '${c.substring(0, c.length - 1)}é';
      if (c.endsWith('a')) return '${c.substring(0, c.length - 1)}e';
      return c;
    }

    if (_isFeminineSubcategory(subKey, subLabelRaw)) {
      if (c.endsWith('é')) return '${c.substring(0, c.length - 1)}á';
      if (c.endsWith('e')) return '${c.substring(0, c.length - 1)}a';
      return c;
    }

    return c;
  }

  String _displayColorName(String raw) {
    final s = raw.trim();
    if (s.isEmpty) return s;
    return s[0].toUpperCase() + s.substring(1);
  }

  String _computeAutoNameWithColor() {
    final subKey = _selectedSubCategoryKey;
    final subLabelRaw = (_kbTypeDisplayName ?? subCategoryLabels[subKey] ?? '')
        .trim();

    String lowerFirst(String s) =>
        s.isEmpty ? s : s[0].toLowerCase() + s.substring(1);
    String upperFirst(String s) =>
        s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

    String colorPart = '';
    if (_selectedColors.isNotEmpty) {
      colorPart = _displayColorName(
        _colorToAdjectiveForSubcategory(
          _selectedColors.first,
          subKey ?? '',
          subLabelRaw,
        ).trim(),
      );
    }

    final subLabel = lowerFirst(subLabelRaw);

    final parts = [
      if (colorPart.isNotEmpty) colorPart,
      if (subLabel.isNotEmpty) subLabel,
    ];

    final name = parts.join(' ').trim();
    return upperFirst(name);
  }

  void _refreshAutoName() {
    final auto = _computeAutoNameWithColor();
    if (auto.trim().isEmpty) return;
    _nameController.text = auto;
  }

  Future<void> _fillWithAi() async {
    if (_isAiLoading) return;

    final user = _auth.currentUser;
    if (user == null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Musíš byť prihlásený.')));
      return;
    }

    if (_localImageFile == null &&
        (_uploadedImageUrl == null || _uploadedImageUrl!.isEmpty)) {
      return;
    }

    setState(() {
      _isAiLoading = true;
      _aiCompleted = false;
      _aiFailed = false;
    });

    _resetProgress();

    try {
      final imageUrl = await _ensureImageUrl();
      if (imageUrl == null || imageUrl.isEmpty) {
        throw Exception('Nepodarilo sa získať URL obrázka.');
      }
      await _analyzeOwnedWardrobeImage(user: user, imageUrl: imageUrl);
    } on TimeoutException {
      _handleOwnedAnalyzerFailure();
    } catch (e) {
      _handleOwnedAnalyzerFailure();
    }
  }

  void _handleOwnedAnalyzerFailure() {
    _stopProgressTimers();
    if (!mounted) return;
    setState(() {
      _aiFailed = true;
      _aiCompleted = false;
      _isAiLoading = false;
    });
  }

  Future<void> _analyzeOwnedWardrobeImage({
    required User user,
    required String imageUrl,
  }) async {
    final storagePath =
        ClothingAnalyzerPipeline.requireOwnedAnalyzerStoragePath(
          _uploadedStoragePath,
        );
    _reachMilestone(0);

    final idToken = await user.getIdToken();
    if (idToken == null || idToken.isEmpty) {
      throw Exception('Nepodarilo sa získať auth token.');
    }

    widget.onAnalyzerRequest?.call();
    final decoded = await ClothingAnalyzerPipeline.analyzeRaw(
      idToken: idToken,
      storagePath: storagePath,
      imageUrl: imageUrl,
    );

    _reachMilestone(1);

    final mapped = AddClothingAnalyzerMapper.map(
      decoded,
      existingAutoName: _computeAutoNameWithColor(),
    );
    _reachMilestone(2);

    print('CHECKPOINT 4 => about to enter setState');
    if (!mounted) return;
    _applyAnalyzerMapperToForm(mapped);

    print('CHECKPOINT 6 => setState finished');

    if (_brandController.text.trim().isNotEmpty) {
      await _saveBrandSuggestion(_brandController.text.trim());
    }

    _reachMilestone(3);
    _reachMilestone(4);
    await Future.delayed(const Duration(milliseconds: 450));

    if (!mounted) return;
    _stopProgressTimers();
  }

  void _applyAnalyzerMapperToForm(AddClothingAnalyzerMapperResult mapped) {
    setState(() {
      final mergedBrand = preferProductLinkBrand(
        existingBrand: _brandController.text,
        analyzerBrand: mapped.brand,
      );
      if (mergedBrand.isNotEmpty) {
        _brandController.text = mergedBrand;
      }

      if (mapped.mainGroupKey != null) {
        _selectedMainGroupKey = mapped.mainGroupKey;
      }
      if (mapped.categoryKey != null) {
        _selectedCategoryKey = mapped.categoryKey;
      }
      if (mapped.subCategoryKey != null) {
        _selectedSubCategoryKey = mapped.subCategoryKey;
      }
      if (mapped.layerRole != null) {
        _selectedLayerRole = mapped.layerRole;
      }
      _aiStylingLayerRole = mapped.aiStylingLayerRole;
      _aiWarmthLevel = mapped.warmthLevel;
      _kbTypeDisplayName = mapped.kbTypeDisplayName;

      if (mapped.displayColors.isNotEmpty) {
        _selectedColors = mapped.displayColors;
        _syncColorDerivatives();
      }
      if (mapped.styles.isNotEmpty) _selectedStyles = mapped.styles;

      _selectedPatterns = mapped.formPatterns;

      if (mapped.seasons.isNotEmpty) {
        _selectedSeasons = mapped.seasons;
      }

      _hiddenAiMetadata = mapped.hiddenAiMetadata;

      _refreshAutoName();

      _baselineSubCategoryKey = _selectedSubCategoryKey;
      _baselineDisplayColors = List<String>.from(_selectedColors);

      _aiCompleted = true;
      _aiFailed = false;
      _isAiLoading = false;
      print('CHECKPOINT 5 => inside setState, loading should end now');
    });
  }

  Future<void> _save() async {
    final user = _auth.currentUser;
    if (user == null) {
      debugPrint('[ADD_CLOTHING_V2_SAVE][save_validation_failed] auth_missing');
      return;
    }
    if (_v2SaveCoordinator.inFlight) {
      debugPrint('[ADD_CLOTHING_V2_SAVE][save_skipped] duplicate_in_flight');
      return;
    }

    try {
      final imageUrl = await _ensureImageUrl();
      if (!mounted) return;
      final src = canonicalProductLinkUrl((_sourceUrl ?? '').trim());
      if (src.isNotEmpty) _sourceUrl = src;

      String? pickValidImageUrl(String? a, [String? b, String? c]) {
        for (final raw in [a, b, c]) {
          final u = (raw ?? '').trim();
          if (isValidProductLinkImageUrl(u)) return u;
        }
        return null;
      }

      final displayImageUrl = pickValidImageUrl(
        imageUrl,
        _uploadedImageUrl,
        _productLinkOriginalImageUrl,
      );
      final originalImageUrl = _fromProductLink
          ? ((_productLinkOriginalImageUrl?.trim().isNotEmpty == true
                    ? _productLinkOriginalImageUrl
                    : displayImageUrl) ??
                displayImageUrl)
          : displayImageUrl;
      final hasImage =
          displayImageUrl != null &&
          isValidProductLinkImageUrl(displayImageUrl);

      ProductImageProcessingSaveDecision? preSaveProcessing;
      if (!widget.isEditing && _fromProductLink && src.isNotEmpty) {
        preSaveProcessing = decideProductLinkImageProcessing(
          sourceUrl: src,
          selectedImageUrl: (displayImageUrl ?? '').trim(),
          personDetected: _productLinkPersonDetected,
          cleanImageUrl: _productLinkCleanImageUrl,
          ownedWardrobeStoragePath: _uploadedStoragePath,
        );
      }

      if (_fromProductLink &&
          !hasImage &&
          preSaveProcessing?.needsProcessing != true) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Chýba platný obrázok produktu. Skús znova načítať odkaz.',
            ),
          ),
        );
        return;
      }
      if (!hasImage && !_fromProductLink) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('Chýba obrázok.')));
        return;
      }

      if (_selectedMainGroupKey == null ||
          _selectedCategoryKey == null ||
          _selectedSubCategoryKey == null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              _fromProductLink
                  ? 'Vyber kategóriu a typ kúsku.'
                  : 'AI nedokončilo kategóriu/typ. Skús znova alebo oprav ručne.',
            ),
          ),
        );
        return;
      }

      if (_selectedColors.isEmpty) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text('Vyber farbu kúsku.')));
        return;
      }

      final finalName = _computeAutoNameWithColor();
      if (finalName.trim().isEmpty) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Chýba farba alebo typ na vytvorenie názvu.'),
          ),
        );
        return;
      }

      final brand = _brandController.text.trim();
      await _saveBrandSuggestion(brand);
      if (!mounted) return;

      final hiddenAi = _hiddenAiFieldsForSave();
      var wardrobeV2PatchRaw = hiddenAi.remove('wardrobeV2');
      // A metadata edit must never trigger reanalysis. During the V1/V2
      // transition, rebuild the save payload only from the authoritative V2
      // fields that were loaded for this existing document.
      if (wardrobeV2PatchRaw is! Map &&
          widget.isEditing &&
          widget.initialData != null) {
        wardrobeV2PatchRaw = _wardrobeV2PayloadFromExistingDoc(
          widget.initialData!,
        );
      }
      if (wardrobeV2PatchRaw is! Map) {
        throw StateError(
          'Gemini analyzer did not return a validated Wardrobe V2 payload.',
        );
      }
      final wardrobeV2Patch = Map<String, dynamic>.from(wardrobeV2PatchRaw);
      final ontology = WardrobeOntologyV2.cached;
      if (ontology == null) {
        throw StateError('wardrobe_v2_not_preloaded');
      }
      final typeEdited =
          (_selectedSubCategoryKey ?? '') != (_baselineSubCategoryKey ?? '');
      final colorEdited = !listEquals(_selectedColors, _baselineDisplayColors);
      final identityOverride = WardrobeV2EditPersistence.applyIdentityOverride(
        payload: wardrobeV2Patch,
        ontology: ontology,
        typeEdited: typeEdited,
        colorEdited: colorEdited,
        selectedSubcategory: _selectedSubCategoryKey,
        selectedCategory: _selectedCategoryKey,
        selectedDisplayColors: _selectedColors,
        currentCanonicalType: wardrobeV2Patch['canonicalType']?.toString(),
      );
      wardrobeV2Patch
        ..clear()
        ..addAll(identityOverride.payload);
      if (widget.isEditing) {
        final editedPatch = WardrobeV2EditPersistence.applyBrandEdit(
          payload: wardrobeV2Patch,
          originalBrand: (widget.initialData?['brand'] ?? '').toString().trim(),
          editedBrand: brand,
        );
        wardrobeV2Patch
          ..clear()
          ..addAll(editedPatch);
      }
      if (identityOverride.typeOverrideApplied) {
        hiddenAi.remove('formality');
      }
      final safeSeasons = _toStringList(hiddenAi['seasons']);

      final seed = (displayImageUrl ?? '').trim();
      if (_fromProductLink && hasImage && seed.isNotEmpty) {
        _productLinkOriginalImageUrl ??= seed;
      }
      String? productLinkSku;
      productLinkSku = src.isNotEmpty
          ? extractProductStyleCodeFromUrl(src)
          : null;
      final processingDecision = preSaveProcessing;
      if (processingDecision != null) {
        debugPrint(
          '[PRODUCT_IMAGE][needs_processing] ${processingDecision.needsProcessing}',
        );
        debugPrint('[PRODUCT_IMAGE][reason] ${processingDecision.reason}');
      }

      final queueImageProcessing = processingDecision?.needsProcessing ?? false;
      final processingReason = processingDecision?.reason;
      final imageProcessingReason =
          (processingReason != null &&
              processingReason.isNotEmpty &&
              processingReason != 'no_product_link')
          ? processingReason
          : null;
      final imageProcessingStatus = queueImageProcessing
          ? kImageProcessingStatusProcessing
          : kImageProcessingStatusDone;
      debugPrint('[ADD_CLOTHING_SAVE][sourceUrl] $src');
      debugPrint('[ADD_CLOTHING_SAVE][imageUrl] ${displayImageUrl ?? ''}');
      debugPrint(
        '[ADD_CLOTHING_SAVE][productImageUrl] ${displayImageUrl ?? ''}',
      );
      debugPrint(
        '[ADD_CLOTHING_SAVE][imageProcessingStatus] $imageProcessingStatus',
      );
      debugPrint(
        '[ADD_CLOTHING_SAVE][imageProcessingJobQueued] $queueImageProcessing',
      );
      debugPrint('[ADD_CLOTHING_SAVE][productLinkSku] ${productLinkSku ?? ''}');

      final compatibilityData = <String, dynamic>{
        ...Map<String, dynamic>.from(wardrobeV2Patch),
        'name': finalName.trim(),
        'brand': brand,
        'mainGroup': _selectedMainGroupKey,
        'mainGroupKey': _selectedMainGroupKey,
        'category': _selectedCategoryKey,
        'categoryKey': _selectedCategoryKey,
        'subCategory': _selectedSubCategoryKey,
        'subCategoryKey': _selectedSubCategoryKey,
        'layerRole':
            _selectedLayerRole ??
            (_selectedSubCategoryKey == null
                ? null
                : subCategoryLayerRoles[_selectedSubCategoryKey!]),
        'colors': _selectedColors,
        if (_selectedBaseColors.isNotEmpty) 'baseColors': _selectedBaseColors,
        if (_selectedColorHex.isNotEmpty) 'colorHex': _selectedColorHex,
        ...hiddenAi,
        if (safeSeasons.isEmpty && !hiddenAi.containsKey('seasons'))
          'seasons': ['celoročne'],
        if (hasImage) ...{
          'imageUrl': displayImageUrl,
          'originalImageUrl': originalImageUrl ?? displayImageUrl,
          'productImageUrl': displayImageUrl,
          'productLinkSeedImageUrl': seed.isNotEmpty ? seed : displayImageUrl,
        },
        'imageVersion': 1,
        if (src.isNotEmpty) 'sourceUrl': src,
        if (!widget.isEditing && _fromProductLink && src.isNotEmpty) ...{
          if (productLinkSku != null && productLinkSku.isNotEmpty)
            'productLinkSku': productLinkSku,
          'imageProcessingStatus': imageProcessingStatus,
          if (imageProcessingReason != null && imageProcessingReason.isNotEmpty)
            'imageProcessingReason': imageProcessingReason,
          'imageProcessingJobQueued': queueImageProcessing,
          'imageProcessingUpdatedAt': FieldValue.serverTimestamp(),
        },
        if (_uploadedStoragePath != null) 'storagePath': _uploadedStoragePath,
        'updatedAt': FieldValue.serverTimestamp(),
        if (!widget.isEditing) 'createdAt': FieldValue.serverTimestamp(),
      };

      // Wardrobe V2 is authoritative. UI labels are resolved from uiProjection
      // and retired aliases must not be recreated after the cleanup stage.
      final data = WardrobeV1Retirement.stripRetiredFields(compatibilityData);

      if (!widget.isEditing && hasImage && _uploadedStoragePath != null) {
        if (!_fromProductLink &&
            _directCatalogStoragePath == _uploadedStoragePath) {
          data['catalogUploadMode'] = _catalogUploadMode;
          data['catalogUploadConfirmed'] = true;
          data['processing'] = {'catalogAi': 'queued'};
        } else {
          data['processing'] = {'cutout': 'queued', 'product': 'queued'};
        }
      }

      final ref = _firestore
          .collection('users')
          .doc(user.uid)
          .collection('wardrobe');

      await _v2SaveCoordinator.persist(
        v2Payload: data,
        write: () async {
          if (widget.isEditing && widget.itemId != null) {
            await ref.doc(widget.itemId!).set(data, SetOptions(merge: true));
            return widget.itemId!;
          }
          final newDoc = ref.doc();
          await newDoc.set(data, SetOptions(merge: true));
          return newDoc.id;
        },
        afterWrite: (savedItemId) async {
          await WardrobeWritePathCutover.instance.afterUxSave(
            isEditing: widget.isEditing,
            itemId: savedItemId,
            savedFields: data,
            storagePath: _uploadedStoragePath,
            fromProductLink: _fromProductLink,
          );
          if (queueImageProcessing) {
            debugPrint('[WARDROBE_IMAGE_PROCESS][queued]');
          }
        },
        navigateAfterSave: (savedItemId) {
          if (mounted) {
            Navigator.pop(context, widget.returnItemId ? savedItemId : true);
          }
        },
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('Uloženie zlyhalo: $e')));
    }
  }

  Widget _productLinkImagePlaceholder() {
    return const ClothingImagePreview(
      image: Center(
        child: SizedBox(
          width: 32,
          height: 32,
          child: CircularProgressIndicator(strokeWidth: 2),
        ),
      ),
    );
  }

  bool get _hasValidBackendPreviewUrl {
    final u = (_uploadedImageUrl ?? '').trim();
    return !_productLinkPreviewFailed &&
        u.isNotEmpty &&
        isValidProductLinkImageUrl(u);
  }

  Widget? _buildClothingPreviewImageChild() {
    if (_localImageFile != null) {
      return Image.file(_localImageFile!, fit: BoxFit.contain);
    }
    if (_hasValidBackendPreviewUrl) {
      return Image.network(
        _uploadedImageUrl!,
        fit: BoxFit.contain,
        loadingBuilder: (context, child, progress) {
          if (progress == null) return child;
          return Stack(
            alignment: Alignment.center,
            children: [
              child,
              const SizedBox(
                width: 28,
                height: 28,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ],
          );
        },
        errorBuilder: (_, __, ___) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted || _productLinkPreviewFailed) return;
            setState(() {
              _productLinkPreviewFailed = true;
              _uploadedImageUrl = null;
            });
          });
          return const Center(
            child: SizedBox(
              width: 32,
              height: 32,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
          );
        },
      );
    }
    return null;
  }

  Widget _buildClothingImagePreview({
    bool allowProductLinkPlaceholder = false,
  }) {
    final imageChild = _buildClothingPreviewImageChild();
    if (imageChild != null) {
      return ClothingImagePreview(image: imageChild);
    }
    if (allowProductLinkPlaceholder && _fromProductLink && _isAiLoading) {
      return _productLinkImagePlaceholder();
    }
    return const SizedBox.shrink();
  }

  Widget _buildProcessingImagePreview() {
    return _buildClothingImagePreview(allowProductLinkPlaceholder: true);
  }

  Widget _buildProgressChecklist() {
    return ClipRRect(
      borderRadius: BorderRadius.circular(22),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
        child: Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(22),
            color: AppSurfacePalette.of(context).scrimInk.withOpacity(0.06),
            border: Border.all(
              color: AppSurfacePalette.of(
                context,
              ).scrimInk.withValues(alpha: 0.1),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                _fromProductLink && _localImageFile == null
                    ? 'Načítavam údaje z odkazu'
                    : 'AI spracovanie',
                style: OotdHeaderStyle.sectionTitle(context),
              ),
              const SizedBox(height: 6),
              Text(
                _fromProductLink && _localImageFile == null
                    ? 'Hľadám údaje a pripravujem obrázok produktu.'
                    : 'Analyzujujeme fotku a pripravujeme formulár.',
                style: OotdHeaderStyle.subtitle(context).copyWith(height: 1.3),
              ),
              const SizedBox(height: 8),
              ...List.generate(_progressSteps.length, (i) {
                final done = _done[i];
                final isActive = !done && i == _activeStepIndex;

                Widget leading;
                if (done) {
                  leading = Icon(
                    Icons.check_circle_rounded,
                    color: AppSurfacePalette.of(context).accent,
                    size: 21,
                  );
                } else if (isActive) {
                  leading = SizedBox(
                    width: 21,
                    height: 21,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: AppSurfacePalette.of(context).accent,
                    ),
                  );
                } else {
                  leading = Icon(
                    Icons.radio_button_unchecked_rounded,
                    color: AppSurfacePalette.of(
                      context,
                    ).scrimInk.withOpacity(0.28),
                    size: 20,
                  );
                }

                return Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(16),
                    color: isActive
                        ? AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.08)
                        : AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.03),
                    border: Border.all(
                      color: isActive
                          ? AppSurfacePalette.of(
                              context,
                            ).scrimInk.withOpacity(0.14)
                          : AppSurfacePalette.of(
                              context,
                            ).scrimInk.withOpacity(0.06),
                    ),
                  ),
                  child: Row(
                    children: [
                      leading,
                      const SizedBox(width: 12),
                      Expanded(
                        child: Text(
                          _progressSteps[i],
                          style: TextStyle(
                            color: done
                                ? AppSurfacePalette.of(context).scrimInk
                                : isActive
                                ? AppSurfacePalette.of(
                                    context,
                                  ).scrimInk.withValues(alpha: 0.7)
                                : AppSurfacePalette.of(
                                    context,
                                  ).scrimInk.withValues(alpha: 0.54),
                            fontWeight: done || isActive
                                ? FontWeight.w700
                                : FontWeight.w500,
                            fontSize: 13.5,
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              }),
            ],
          ),
        ),
      ),
    );
  }

  ProductLinkFailureRetryKind get _productLinkRetryKind =>
      productLinkFailureRetryKind(
        hasOwnedAnalyzerSource: _hasOwnedAnalyzerSource,
        imageHandoffFailed:
            _fromProductLink &&
            !_hasOwnedAnalyzerSource &&
            !_productLinkOwnedImageReady &&
            (_productLinkSeedImageUrl ?? '').trim().isNotEmpty,
      );

  String _aiErrorMessage() {
    if (!_fromProductLink) {
      return 'AI analýza zlyhala. Skús znova, alebo pokračuj manuálne.';
    }
    switch (_productLinkRetryKind) {
      case ProductLinkFailureRetryKind.analyzer:
        return 'AI analýza zlyhala. Obrázok ostáva nahratý. Skús analýzu znova.';
      case ProductLinkFailureRetryKind.imageHandoff:
        return 'Obrázok z odkazu sa nepodarilo pripraviť. Skús znova.';
      case ProductLinkFailureRetryKind.metadata:
        return 'Údaje z odkazu sa nepodarilo načítať. Skús znova.';
    }
  }

  String _aiRetryLabel() {
    if (!_fromProductLink) return 'Skús AI znova';
    switch (_productLinkRetryKind) {
      case ProductLinkFailureRetryKind.analyzer:
        return 'Skús AI znova';
      case ProductLinkFailureRetryKind.imageHandoff:
        return 'Skús obrázok znova';
      case ProductLinkFailureRetryKind.metadata:
        return 'Skús odkaz znova';
    }
  }

  void _retryFailedAiStep() {
    if (_fromProductLink &&
        _productLinkRetryKind == ProductLinkFailureRetryKind.analyzer) {
      _fillWithAi();
      return;
    }
    if (_fromProductLink) {
      _fillWithProductLinkAi();
      return;
    }
    _fillWithAi();
  }

  Widget _buildAiError() {
    return ClipRRect(
      borderRadius: BorderRadius.circular(22),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(22),
            color: Colors.red.withOpacity(0.08),
            border: Border.all(color: Colors.red.withOpacity(0.18)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(
                    Icons.error_outline_rounded,
                    color: Colors.redAccent,
                    size: 22,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      _aiErrorMessage(),
                      style: TextStyle(
                        color: AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.7),
                        fontSize: 13,
                        height: 1.3,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: _isAiLoading ? null : _retryFailedAiStep,
                  icon: const Icon(Icons.refresh_rounded, size: 18),
                  label: Text(_aiRetryLabel()),
                  style: TextButton.styleFrom(
                    foregroundColor: AppSurfacePalette.of(context).scrimInk,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  List<String> _sortedSubCategoryKeys() {
    final keys = <String>{};
    for (final subs in subCategoryTree.values) {
      keys.addAll(subs);
    }
    final list = keys.toList();
    list.sort((a, b) {
      final la = subCategoryLabels[a] ?? a;
      final lb = subCategoryLabels[b] ?? b;
      return la.compareTo(lb);
    });
    return list;
  }

  String _clothingTypeFieldDisplay(String? subKey) {
    final kbName = _kbTypeDisplayName?.trim();
    if (kbName != null && kbName.isNotEmpty) return kbName;
    if (subKey == null || subKey.isEmpty) return 'Vyber...';
    return subCategoryLabels[subKey] ?? subKey;
  }

  Widget _buildClothingTypeField() {
    return _buildSingleSelectField(
      label: 'Typ oblečenia',
      options: _sortedSubCategoryKeys(),
      selected: _selectedSubCategoryKey,
      formatOption: (key) => subCategoryLabels[key] ?? key,
      formatSelected: _clothingTypeFieldDisplay,
      onChanged: (subKey) => setState(() {
        if (subKey == null || subKey.isEmpty) {
          _selectedMainGroupKey = null;
          _selectedCategoryKey = null;
          _selectedSubCategoryKey = null;
          _selectedLayerRole = null;
          _kbTypeDisplayName = null;
        } else {
          _kbTypeDisplayName = null;
          _selectedSubCategoryKey = subKey;
          _selectedCategoryKey = CategoryPicker.categoryKeyForSubKey(subKey);
          _selectedMainGroupKey = CategoryPicker.mainGroupKeyForCategoryKey(
            _selectedCategoryKey,
          );
          _selectedLayerRole = subCategoryLayerRoles[subKey];
        }
        _refreshAutoName();
      }),
    );
  }

  Widget _buildGeneratedNameField() {
    final auto = _computeAutoNameWithColor();
    final pageTitle = (_productLinkPageTitle ?? '').trim();
    final name = auto.isNotEmpty ? auto : (_fromProductLink ? pageTitle : '');
    return InputDecorator(
      decoration: InputDecoration(
        labelText: 'Názov',
        labelStyle: _addClothingLabelStyle(context),
        floatingLabelStyle: _addClothingLabelStyle(context),
        filled: true,
        fillColor: AppSurfacePalette.of(context).scrimInk.withOpacity(0.05),
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 14,
          vertical: 16,
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(16),
          borderSide: BorderSide(
            color: AppSurfacePalette.of(context).scrimInk.withOpacity(0.10),
          ),
        ),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
      ),
      child: Text(
        name.isEmpty ? 'Vyber...' : name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          color: name.isEmpty
              ? AppSurfacePalette.of(context).scrimInk.withValues(alpha: 0.54)
              : AppSurfacePalette.of(context).scrimInk,
        ),
      ),
    );
  }

  Widget _brandAutoComplete() {
    final options = _brandOptions;

    return Autocomplete<String>(
      initialValue: TextEditingValue(text: _brandController.text),
      optionsBuilder: (TextEditingValue textEditingValue) {
        final q = textEditingValue.text.trim().toLowerCase();
        if (q.isEmpty) return options.take(25);
        return options
            .where((b) {
              final normalized = b.trim().toLowerCase();
              // An exact free-form value is already the selected value. Do
              // not leave an autocomplete overlay over the remaining form.
              return normalized != q && normalized.contains(q);
            })
            .take(50);
      },
      onSelected: (String selection) {
        _brandController.text = selection;
        _saveBrandSuggestion(selection);
      },
      fieldViewBuilder: (context, controller, focusNode, onFieldSubmitted) {
        controller.text = _brandController.text;
        controller.selection = TextSelection.fromPosition(
          TextPosition(offset: controller.text.length),
        );

        return TextField(
          controller: controller,
          focusNode: focusNode,
          onTapOutside: (_) => focusNode.unfocus(),
          style: TextStyle(color: AppSurfacePalette.of(context).scrimInk),
          decoration: InputDecoration(
            labelText: 'Značka',
            hintText: 'Doplň, ak ju poznáš',
            hintStyle: TextStyle(
              color: AppSurfacePalette.of(
                context,
              ).scrimInk.withValues(alpha: 0.38),
            ),
            labelStyle: _addClothingLabelStyle(context),
            floatingLabelStyle: _addClothingLabelStyle(context),
            filled: true,
            fillColor: AppSurfacePalette.of(context).scrimInk.withOpacity(0.05),
            contentPadding: const EdgeInsets.symmetric(
              horizontal: 14,
              vertical: 16,
            ),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(16),
              borderSide: BorderSide(
                color: AppSurfacePalette.of(context).scrimInk.withOpacity(0.10),
              ),
            ),
            focusedBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(16),
              borderSide: BorderSide(
                color: AppSurfacePalette.of(context).accent.withOpacity(0.55),
                width: 1.2,
              ),
            ),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
            suffixIcon: _brandsLoaded
                ? Icon(
                    Icons.arrow_drop_down_rounded,
                    color: AppSurfacePalette.of(
                      context,
                    ).scrimInk.withValues(alpha: 0.7),
                  )
                : const Padding(
                    padding: EdgeInsets.all(12),
                    child: SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                  ),
          ),
          onChanged: (v) => _brandController.text = v,
          onEditingComplete: () {
            final txt = controller.text.trim();
            _brandController.text = txt;
            _saveBrandSuggestion(txt);
            onFieldSubmitted();
            focusNode.unfocus();
            FocusManager.instance.primaryFocus?.unfocus();
          },
        );
      },
    );
  }

  Widget _buildSingleSelectField({
    required String label,
    required List<String> options,
    required String? selected,
    required ValueChanged<String?> onChanged,
    String Function(String value)? formatOption,
    String Function(String? selected)? formatSelected,
  }) {
    String display(String? v) {
      if (formatSelected != null) return formatSelected(v);
      if (v == null || v.isEmpty) return 'Vyber...';
      return formatOption != null ? formatOption(v) : v;
    }

    final text = display(selected);

    return InkWell(
      borderRadius: BorderRadius.circular(16),
      onTap: () async {
        final result = await _openSingleSelectBottomSheet(
          title: label,
          options: options,
          selected: selected,
          formatOption: formatOption,
        );
        if (result != null) onChanged(result);
      },
      child: InputDecorator(
        decoration: InputDecoration(
          labelText: label,
          labelStyle: _addClothingLabelStyle(context),
          floatingLabelStyle: _addClothingLabelStyle(context),
          filled: true,
          fillColor: AppSurfacePalette.of(context).scrimInk.withOpacity(0.05),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 14,
            vertical: 16,
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: BorderSide(
              color: AppSurfacePalette.of(context).scrimInk.withOpacity(0.10),
            ),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: BorderSide(
              color: AppSurfacePalette.of(context).accent.withOpacity(0.55),
              width: 1.2,
            ),
          ),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(16)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(
                text,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: (selected == null || selected.isEmpty)
                      ? AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.54)
                      : AppSurfacePalette.of(context).scrimInk,
                ),
              ),
            ),
            const SizedBox(width: 8),
            Icon(
              Icons.keyboard_arrow_down_rounded,
              color: AppSurfacePalette.of(
                context,
              ).scrimInk.withValues(alpha: 0.7),
            ),
          ],
        ),
      ),
    );
  }

  Future<String?> _openSingleSelectBottomSheet({
    required String title,
    required List<String> options,
    required String? selected,
    String Function(String value)? formatOption,
  }) async {
    return showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppSurfacePalette.of(context).bgBottom,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (ctx) {
        String query = '';

        List<String> filtered() {
          final q = query.trim().toLowerCase();
          if (q.isEmpty) return options;
          return options.where((o) {
            final label = formatOption != null ? formatOption(o) : o;
            return o.toLowerCase().contains(q) ||
                label.toLowerCase().contains(q);
          }).toList();
        }

        final height = MediaQuery.of(ctx).size.height * 0.75;

        return StatefulBuilder(
          builder: (ctx, setSheetState) {
            final items = filtered();

            return SafeArea(
              child: SizedBox(
                height: height,
                child: Padding(
                  padding: EdgeInsets.only(
                    left: 16,
                    right: 16,
                    bottom: 12 + MediaQuery.of(ctx).viewInsets.bottom,
                    top: 4,
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          color: AppSurfacePalette.of(context).scrimInk,
                          fontSize: 18,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 10),
                      TextField(
                        style: TextStyle(
                          color: AppSurfacePalette.of(context).scrimInk,
                        ),
                        decoration: InputDecoration(
                          prefixIcon: Icon(
                            Icons.search,
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.7),
                          ),
                          hintText: 'Hľadať...',
                          hintStyle: TextStyle(
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.38),
                          ),
                          filled: true,
                          fillColor: AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.05),
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(16),
                            borderSide: BorderSide(
                              color: AppSurfacePalette.of(
                                context,
                              ).scrimInk.withOpacity(0.10),
                            ),
                          ),
                          enabledBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(16),
                            borderSide: BorderSide(
                              color: AppSurfacePalette.of(
                                context,
                              ).scrimInk.withOpacity(0.10),
                            ),
                          ),
                          focusedBorder: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(16),
                            borderSide: BorderSide(
                              color: AppSurfacePalette.of(
                                context,
                              ).accent.withOpacity(0.45),
                            ),
                          ),
                        ),
                        onChanged: (v) => setSheetState(() => query = v),
                      ),
                      const SizedBox(height: 10),
                      Expanded(
                        child: ListView.builder(
                          itemCount: items.length,
                          itemBuilder: (ctx, i) {
                            final o = items[i];
                            final checked = (selected == o);
                            final label = formatOption != null
                                ? formatOption(o)
                                : o;

                            return ListTile(
                              contentPadding: EdgeInsets.zero,
                              title: Text(
                                label,
                                style: TextStyle(
                                  color: AppSurfacePalette.of(context).scrimInk,
                                ),
                              ),
                              trailing: checked
                                  ? Icon(
                                      Icons.check_circle_rounded,
                                      color: AppSurfacePalette.of(
                                        context,
                                      ).accent,
                                    )
                                  : const SizedBox(width: 24, height: 24),
                              onTap: () => Navigator.of(ctx).pop(o),
                            );
                          },
                        ),
                      ),
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          OotdSecondaryTextButton(
                            label: 'Zrušiť',
                            onPressed: () => Navigator.of(ctx).pop(null),
                          ),
                          const Spacer(),
                          OotdSecondaryTextButton(
                            label: 'Vymazať',
                            onPressed: () => Navigator.of(ctx).pop(''),
                          ),
                          const SizedBox(width: 8),
                          OotdPrimaryButton(
                            text: 'Hotovo',
                            onPressed: () =>
                                Navigator.of(ctx).pop(selected ?? ''),
                            showTrailingArrow: false,
                            borderRadius: 14,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 18,
                              vertical: 12,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            );
          },
        );
      },
    ).then((value) {
      if (value == null) return null;
      if (value.isEmpty) return '';
      return value;
    });
  }

  Widget _buildLinkPartialHint() {
    return Text(
      'Niektoré údaje z odkazu sa nepodarilo vyplniť.',
      style: TextStyle(
        color: AppSurfacePalette.of(context).accent.withOpacity(0.92),
        fontSize: 12.5,
        fontWeight: FontWeight.w600,
        height: 1.35,
      ),
    );
  }

  Widget _buildForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 12),
        if (_fromProductLink && _linkAnalysisPartial) ...[
          _buildLinkPartialHint(),
          const SizedBox(height: 14),
        ],
        if (_localImageFile != null || _hasValidBackendPreviewUrl)
          _buildClothingImagePreview()
        else if (_fromProductLink)
          _productLinkImagePlaceholder(),
        if (_fromProductLink && !_productLinkOwnedImageReady) ...[
          const SizedBox(height: 10),
          TextButton.icon(
            onPressed: _isAiLoading ? null : _pickPhotoForProductLinkFallback,
            icon: const Icon(Icons.photo_camera_outlined, size: 18),
            label: const Text('Použiť fotku z galérie alebo fotoaparátu'),
            style: TextButton.styleFrom(
              foregroundColor: AppSurfacePalette.of(
                context,
              ).scrimInk.withValues(alpha: 0.7),
            ),
          ),
          if ((_productLinkSeedImageUrl ?? '').trim().isNotEmpty)
            TextButton(
              onPressed: _isAiLoading ? null : _retryProductLinkOwnedImage,
              style: TextButton.styleFrom(
                foregroundColor: AppSurfacePalette.of(
                  context,
                ).scrimInk.withValues(alpha: 0.54),
              ),
              child: const Text('Skús pripraviť obrázok znova'),
            ),
        ],
        const SizedBox(height: 12),
        _buildGeneratedNameField(),
        const SizedBox(height: 12),
        _buildSingleSelectField(
          label: 'Farba',
          options: ColorNamingService.instance.chipColorOptions(
            _selectedColors,
          ),
          selected: _selectedColors.isEmpty ? null : _selectedColors.first,
          formatOption: _displayColorName,
          onChanged: (v) => setState(() {
            if (v == null || v.isEmpty) {
              _selectedColors = [];
              _selectedBaseColors = [];
              _selectedColorHex = [];
            } else {
              _selectedColors = [v];
              _syncColorDerivatives();
            }
            _refreshAutoName();
          }),
        ),
        const SizedBox(height: 12),
        _brandAutoComplete(),
        const SizedBox(height: 12),
        _buildClothingTypeField(),
        const SizedBox(height: 12),
        WardrobeQuestionnaireSaveButton(
          onSave: _save,
          onSavingChanged: (saving) {
            setState(() => _isSavingQuestionnaire = saving);
          },
        ),
        const SizedBox(height: 10),
        if (_uploadedImageUrl != null && _uploadedImageUrl!.isNotEmpty)
          OutlinedButton.icon(
            onPressed: () {
              final payload = <String, dynamic>{
                'name': _computeAutoNameWithColor(),
                'brand': _brandController.text.trim(),
                'mainGroupKey': _selectedMainGroupKey,
                'categoryKey': _selectedCategoryKey,
                'subCategoryKey': _selectedSubCategoryKey,
                'color': _selectedColors,
                'style': _selectedStyles,
                'pattern': _selectedPatterns,
                'season': _selectedSeasons,
                'imageUrl': _uploadedImageUrl,
              };

              Navigator.push(
                context,
                MaterialPageRoute(
                  builder: (_) =>
                      StylistChatScreen(initialClothingData: payload),
                ),
              );
            },
            icon: const Icon(Icons.chat_bubble_outline_rounded),
            label: const Text('Poradiť sa o tomto kúsku'),
            style: OutlinedButton.styleFrom(
              foregroundColor: AppSurfacePalette.of(context).scrimInk,
              side: BorderSide(
                color: AppSurfacePalette.of(context).scrimInk.withOpacity(0.14),
              ),
              padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 14),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(16),
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildLuxuryEmptyState() {
    Widget glassCard({
      required Widget child,
      EdgeInsets? padding,
      double opacity = 0.06,
    }) {
      return ClipRRect(
        borderRadius: BorderRadius.circular(24),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
          child: Container(
            padding: padding ?? const EdgeInsets.all(16),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(24),
              color: AppSurfacePalette.of(
                context,
              ).scrimInk.withOpacity(opacity),
              border: Border.all(
                color: AppSurfacePalette.of(
                  context,
                ).scrimInk.withValues(alpha: 0.1),
              ),
            ),
            child: child,
          ),
        ),
      );
    }

    return OotdLuxuryBackground(
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 16),
          child: Column(
            children: [
              glassCard(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                child: Row(
                  children: [
                    InkWell(
                      borderRadius: BorderRadius.circular(999),
                      onTap: () => Navigator.pop(context),
                      child: Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.08),
                          border: Border.all(
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.1),
                          ),
                        ),
                        child: Icon(
                          Icons.arrow_back_rounded,
                          color: AppSurfacePalette.of(context).scrimInk,
                          size: 20,
                        ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Pridať oblečenie',
                            style: TextStyle(
                              color: AppSurfacePalette.of(context).scrimInk,
                              fontSize: 18,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                          SizedBox(height: 2),
                          Text(
                            'Pridaj nový kúsok do svojho šatníka',
                            style: TextStyle(
                              color: AppSurfacePalette.of(
                                context,
                              ).scrimInk.withValues(alpha: 0.6),
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 22),
              glassCard(
                padding: const EdgeInsets.all(18),
                opacity: 0.07,
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 46,
                      height: 46,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: AppSurfacePalette.of(
                          context,
                        ).accent.withOpacity(0.12),
                        border: Border.all(
                          color: AppSurfacePalette.of(
                            context,
                          ).accent.withOpacity(0.18),
                        ),
                      ),
                      child: Icon(
                        Icons.auto_awesome_outlined,
                        color: AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.7),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        'Vyber fotku a AI automaticky rozpozná typ oblečenia a farbu.',
                        style: TextStyle(
                          color: AppSurfacePalette.of(
                            context,
                          ).scrimInk.withValues(alpha: 0.7),
                          fontSize: 13,
                          height: 1.38,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              const Spacer(),
              Container(
                width: 150,
                height: 150,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: RadialGradient(
                    colors: [
                      AppSurfacePalette.of(context).accent.withOpacity(0.16),
                      AppSurfacePalette.of(context).scrimInk.withOpacity(0.04),
                      Colors.transparent,
                    ],
                  ),
                ),
                child: Center(
                  child: Container(
                    width: 92,
                    height: 92,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: AppSurfacePalette.of(
                        context,
                      ).scrimInk.withOpacity(0.08),
                      border: Border.all(
                        color: AppSurfacePalette.of(
                          context,
                        ).scrimInk.withValues(alpha: 0.12),
                      ),
                    ),
                    child: Icon(
                      Icons.checkroom_rounded,
                      color: AppSurfacePalette.of(context).scrimInk,
                      size: 44,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 22),
              Text(
                'Pridaj nový kúsok',
                style: TextStyle(
                  color: AppSurfacePalette.of(context).scrimInk,
                  fontSize: 24,
                  fontWeight: FontWeight.w900,
                ),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              Text(
                'Odfotiť alebo vybrať fotku z galérie a pokračovať do AI spracovania.',
                style: TextStyle(
                  color: AppSurfacePalette.of(
                    context,
                  ).scrimInk.withValues(alpha: 0.6),
                  fontSize: 13.5,
                  height: 1.4,
                ),
                textAlign: TextAlign.center,
              ),
              const Spacer(),
              SizedBox(
                width: double.infinity,
                child: InkWell(
                  borderRadius: BorderRadius.circular(999),
                  onTap: () => AddClothingScreen.openFromPicker(context),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 18,
                      vertical: 16,
                    ),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(999),
                      color: AppSurfacePalette.of(
                        context,
                      ).scrimInk.withOpacity(0.94),
                    ),
                    child: const Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(
                          Icons.camera_alt_rounded,
                          color: Colors.black87,
                          size: 20,
                        ),
                        SizedBox(width: 10),
                        Text(
                          'Začať pridávanie',
                          style: TextStyle(
                            color: Colors.black,
                            fontWeight: FontWeight.w800,
                            fontSize: 15,
                          ),
                        ),
                        SizedBox(width: 10),
                        Icon(
                          Icons.arrow_forward_ios_rounded,
                          color: Colors.black54,
                          size: 16,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              glassCard(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Pre lepší výsledok',
                      style: TextStyle(
                        color: AppSurfacePalette.of(context).scrimInk,
                        fontWeight: FontWeight.w800,
                        fontSize: 14,
                      ),
                    ),
                    SizedBox(height: 10),
                    _TipRow(
                      icon: Icons.check_rounded,
                      text: 'Kúsok polož alebo zaves rovno',
                    ),
                    _TipRow(
                      icon: Icons.check_rounded,
                      text: 'Foť bez zbytočných predmetov okolo',
                    ),
                    _TipRow(
                      icon: Icons.check_rounded,
                      text: 'Nenechaj oblečenie príliš tmavé',
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final showPick =
        !_isAiLoading &&
        _localImageFile == null &&
        (_uploadedImageUrl == null || _uploadedImageUrl!.isEmpty) &&
        !widget.isEditing &&
        !_fromProductLink;

    final showLoader = _isAiLoading;
    final showForm =
        _aiCompleted ||
        widget.isEditing ||
        (_aiFailed && !_fromProductLink) ||
        (_aiFailed && _fromProductLink && _hasOwnedAnalyzerSource);

    if (showPick) {
      return Scaffold(
        backgroundColor: AppSurfacePalette.of(context).bgBottom,
        body: _buildLuxuryEmptyState(),
      );
    }

    final screen = Theme(
      data: _addClothingFormTheme(context),
      child: Scaffold(
        backgroundColor: AppSurfacePalette.of(context).bgBottom,
        body: OotdLuxuryBackground(
          child: SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(22),
                    child: BackdropFilter(
                      filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 12,
                        ),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(22),
                          color: AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.06),
                          border: Border.all(
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.1),
                          ),
                        ),
                        child: Row(
                          children: [
                            OotdBackButton(
                              onTap: () {
                                if (!_isSavingQuestionnaire) {
                                  Navigator.pop(context);
                                }
                              },
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    widget.isEditing
                                        ? 'Upraviť oblečenie'
                                        : 'Pridať oblečenie',
                                    style: OotdHeaderStyle.screenTitle(
                                      context,
                                      fontSize: 18,
                                      fontWeight: FontWeight.w900,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    showLoader
                                        ? (_fromProductLink &&
                                                  _localImageFile == null &&
                                                  !_hasOwnedAnalyzerSource
                                              ? 'Načítavam údaje z odkazu'
                                              : 'AI spracováva obrázok')
                                        : _fromProductLink
                                        ? (_hasOwnedAnalyzerSource
                                              ? (_aiFailed
                                                    ? 'Obrázok je pripravený, skús analýzu znova'
                                                    : 'Skontroluj a ulož detaily kúsku')
                                              : 'Skontroluj názov, značku a náhľad z odkazu')
                                        : 'Skontroluj a ulož detaily kúsku',
                                    style: OotdHeaderStyle.subtitle(context),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),
                  if (showLoader) ...[
                    _buildProcessingImagePreview(),
                    const SizedBox(height: 14),
                    _buildProgressChecklist(),
                  ],
                  if (_aiFailed) ...[
                    const SizedBox(height: 14),
                    _buildAiError(),
                  ],
                  if (showForm) ...[
                    const SizedBox(height: 14),
                    ExcludeFocus(
                      excluding: _isSavingQuestionnaire,
                      child: AbsorbPointer(
                        absorbing: _isSavingQuestionnaire,
                        child: _buildForm(),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
    return PopScope(canPop: !_isSavingQuestionnaire, child: screen);
  }
}

/// Product URL entry — frontend-ready; scraping hooks into [loadProductFromUrl].
class _AddClothingProductLinkScreen extends StatefulWidget {
  const _AddClothingProductLinkScreen();

  @override
  State<_AddClothingProductLinkScreen> createState() =>
      _AddClothingProductLinkScreenState();
}

class _AddClothingProductLinkScreenState
    extends State<_AddClothingProductLinkScreen> {
  final TextEditingController _urlController = TextEditingController();
  bool _loading = false;
  bool _hasNavigatedToAnalyze = false;

  @override
  void dispose() {
    _urlController.dispose();
    super.dispose();
  }

  Future<void> _loadProductFromUrl() async {
    if (_loading || _hasNavigatedToAnalyze) return;

    final raw = _urlController.text.trim();
    debugPrint('[ADD_CLOTHING_LINK] load tapped raw="$raw"');
    if (!isValidProductLinkUrl(raw)) {
      debugPrint('[ADD_CLOTHING_LINK] validation failed');
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Zadaj platný link na produkt.')),
      );
      return;
    }

    final normalized = normalizeProductLinkUrl(raw);
    setState(() => _loading = true);
    if (!mounted || _hasNavigatedToAnalyze) return;
    _hasNavigatedToAnalyze = true;

    debugPrint('[ADD_LINK_FLOW][navigate_analyzing_once]');
    await Navigator.of(context).pushReplacement(
      MaterialPageRoute(
        builder: (_) => AddClothingScreen(
          initialData: <String, dynamic>{
            '_analyzeLinkOnLoad': true,
            '_pendingLinkUrl': normalized,
            'sourceUrl': normalized,
            '_fromProductLink': true,
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppSurfacePalette.of(context).bgBottom,
      body: Stack(
        children: [
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [
                    AppSurfacePalette.of(context).bgTop,
                    AppSurfacePalette.of(context).bgMid,
                    AppSurfacePalette.of(context).bgBottom,
                  ],
                ),
              ),
            ),
          ),
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    Colors.black.withOpacity(0.80),
                    Colors.black.withOpacity(0.32),
                    Colors.black.withOpacity(0.88),
                  ],
                ),
              ),
            ),
          ),
          SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(18, 14, 18, 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      InkWell(
                        borderRadius: BorderRadius.circular(999),
                        onTap: _loading || _hasNavigatedToAnalyze
                            ? null
                            : () => Navigator.pop(context),
                        child: Container(
                          width: 42,
                          height: 42,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withOpacity(0.08),
                            border: Border.all(
                              color: AppSurfacePalette.of(
                                context,
                              ).scrimInk.withValues(alpha: 0.1),
                            ),
                          ),
                          child: Icon(
                            Icons.arrow_back_rounded,
                            color: AppSurfacePalette.of(context).scrimInk,
                            size: 20,
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Pridať cez link',
                              style: TextStyle(
                                color: AppSurfacePalette.of(context).scrimInk,
                                fontSize: 20,
                                fontWeight: FontWeight.w900,
                              ),
                            ),
                            SizedBox(height: 3),
                            Text(
                              'Vlož odkaz z obchodu s oblečením',
                              style: TextStyle(
                                color: AppSurfacePalette.of(
                                  context,
                                ).scrimInk.withValues(alpha: 0.6),
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 28),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(22),
                    child: BackdropFilter(
                      filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
                      child: Container(
                        width: double.infinity,
                        padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(22),
                          color: AppSurfacePalette.of(
                            context,
                          ).scrimInk.withOpacity(0.06),
                          border: Border.all(
                            color: AppSurfacePalette.of(
                              context,
                            ).scrimInk.withValues(alpha: 0.1),
                          ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Container(
                                  width: 40,
                                  height: 40,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: AppSurfacePalette.of(
                                      context,
                                    ).accent.withOpacity(0.12),
                                    border: Border.all(
                                      color: AppSurfacePalette.of(
                                        context,
                                      ).accent.withOpacity(0.18),
                                    ),
                                  ),
                                  child: Icon(
                                    Icons.link_rounded,
                                    color: AppSurfacePalette.of(context).accent,
                                    size: 20,
                                  ),
                                ),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Text(
                                    'Podporované obchody',
                                    style: TextStyle(
                                      color: AppSurfacePalette.of(
                                        context,
                                      ).scrimInk,
                                      fontWeight: FontWeight.w800,
                                      fontSize: 14.5,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 8),
                            Text(
                              'Zara, AboutYou, Zalando, H&M a podobné e-shopy.',
                              style: TextStyle(
                                color: AppSurfacePalette.of(
                                  context,
                                ).scrimInk.withValues(alpha: 0.6),
                                fontSize: 13,
                                height: 1.35,
                              ),
                            ),
                            const SizedBox(height: 18),
                            TextField(
                              controller: _urlController,
                              enabled: !_loading,
                              keyboardType: TextInputType.url,
                              textInputAction: TextInputAction.done,
                              autocorrect: false,
                              style: TextStyle(
                                color: AppSurfacePalette.of(context).scrimInk,
                              ),
                              decoration: InputDecoration(
                                hintText: 'Vlož link na produkt',
                                hintStyle: TextStyle(
                                  color: AppSurfacePalette.of(
                                    context,
                                  ).scrimInk.withOpacity(0.38),
                                ),
                                filled: true,
                                fillColor: AppSurfacePalette.of(
                                  context,
                                ).scrimInk.withOpacity(0.06),
                                border: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(16),
                                  borderSide: BorderSide(
                                    color: AppSurfacePalette.of(
                                      context,
                                    ).scrimInk.withValues(alpha: 0.12),
                                  ),
                                ),
                                enabledBorder: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(16),
                                  borderSide: BorderSide(
                                    color: AppSurfacePalette.of(
                                      context,
                                    ).scrimInk.withValues(alpha: 0.12),
                                  ),
                                ),
                                focusedBorder: OutlineInputBorder(
                                  borderRadius: BorderRadius.circular(16),
                                  borderSide: BorderSide(
                                    color: AppSurfacePalette.of(
                                      context,
                                    ).accent.withOpacity(0.45),
                                  ),
                                ),
                              ),
                              onSubmitted: (_) {
                                if (!_loading) _loadProductFromUrl();
                              },
                            ),
                            const SizedBox(height: 16),
                            SizedBox(
                              width: double.infinity,
                              child: InkWell(
                                borderRadius: BorderRadius.circular(999),
                                onTap: _loading ? null : _loadProductFromUrl,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 18,
                                    vertical: 15,
                                  ),
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(999),
                                    color: _loading
                                        ? AppSurfacePalette.of(
                                            context,
                                          ).scrimInk.withOpacity(0.55)
                                        : AppSurfacePalette.of(
                                            context,
                                          ).scrimInk.withOpacity(0.94),
                                  ),
                                  child: Row(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      if (_loading) ...[
                                        const SizedBox(
                                          width: 18,
                                          height: 18,
                                          child: CircularProgressIndicator(
                                            strokeWidth: 2.2,
                                            color: Colors.black54,
                                          ),
                                        ),
                                        const SizedBox(width: 10),
                                        const Text(
                                          'Načítavam…',
                                          style: TextStyle(
                                            color: Colors.black87,
                                            fontWeight: FontWeight.w800,
                                            fontSize: 15,
                                          ),
                                        ),
                                      ] else ...[
                                        const Icon(
                                          Icons.download_rounded,
                                          color: Colors.black87,
                                          size: 20,
                                        ),
                                        const SizedBox(width: 10),
                                        const Text(
                                          'Načítať produkt',
                                          style: TextStyle(
                                            color: Colors.black,
                                            fontWeight: FontWeight.w800,
                                            fontSize: 15,
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
