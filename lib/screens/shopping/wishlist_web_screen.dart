import 'dart:async';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:outfitofTheDay/Services/wishlist_web_service.dart';
import '../../Services/shopping_wishlist_v2_service.dart';
import '../../models/shopping_ui_feature_flags.dart';
import '../../models/partner_web_results.dart';
import '../../widgets/home/home_luxury_palette.dart';
import '../../widgets/partner_product_thumbnail.dart';
import 'shopping_wishlist_v2_screen.dart';
import 'marketplace_screen.dart';

class WishlistWebScreen extends StatefulWidget {
  const WishlistWebScreen({
    super.key,
    this.controller,
    this.initialItemId,
    this.openLink,
    this.showCatalog = true,
  });
  final WishlistWebController? controller;
  final String? initialItemId;
  final Future<bool> Function(Uri)? openLink;
  final bool showCatalog;
  @override
  State<WishlistWebScreen> createState() => _WishlistWebScreenState();
}

class _WishlistWebScreenState extends State<WishlistWebScreen>
    with WidgetsBindingObserver {
  WishlistWebController get _controller =>
      widget.controller ?? WishlistWebController.instance;
  final Set<String> _animated = {};
  bool _adding = false;
  Timer? _freshnessTicker;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _freshnessTicker = Timer.periodic(const Duration(minutes: 5), (_) {
      if (mounted) setState(() {});
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_controller.load(force: true));
    });
  }

  @override
  void dispose() {
    _freshnessTicker?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed)
      unawaited(_controller.load(force: true));
  }

  void _message(String value) {
    if (mounted)
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(value)));
  }

  Future<void> _add() async {
    if (_adding) return;
    final url = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      builder: (context) => const _UrlEditor(),
    );
    if (url == null || !mounted) return;
    setState(() => _adding = true);
    try {
      final item = await _controller.add(url);
      if (item != null) {
        _message(
          item.checkedAt == null
              ? 'Odkaz uložený. Údaje z obchodu zatiaľ neoverené.'
              : 'Pridané do wishlistu.',
        );
      }
    } catch (e) {
      _message(wishlistError(e));
    } finally {
      if (mounted) setState(() => _adding = false);
    }
  }

  Future<void> _edit(WishlistWebItem item) async {
    final result = await showModalBottomSheet<_TrackingInput>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _TrackingEditor(item: item),
    );
    if (result == null || !mounted) return;
    try {
      await _controller.update(
        item,
        targetPriceMinor: result.price,
        size: result.size,
        enabled: result.enabled,
      );
      _message(result.enabled ? 'Sledovanie zapnuté.' : 'Sledovanie vypnuté.');
    } catch (e) {
      _message(wishlistError(e));
    }
  }

  Future<void> _remove(WishlistWebItem item) async {
    final agree = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Odstrániť produkt?'),
        content: const Text('Zruší sa aj jeho sledovanie.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Ponechať'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Odstrániť'),
          ),
        ],
      ),
    );
    if (agree != true || !mounted) return;
    try {
      await _controller.remove(item);
    } catch (e) {
      _message(wishlistError(e));
    }
  }

  Future<void> _refresh(WishlistWebItem item) async {
    try {
      await _controller.refresh(item);
    } catch (e) {
      _message(wishlistError(e));
    }
  }

  Future<void> _open(WishlistWebItem item) async {
    final uri = PartnerWebLinkPolicy.productUri(item.store, item.url);
    if (uri == null) return;
    try {
      final ok =
          await (widget.openLink?.call(uri) ??
              launchUrl(uri, mode: LaunchMode.externalApplication));
      if (!ok) _message('Odkaz sa nepodarilo otvoriť.');
    } catch (_) {
      _message('Odkaz sa nepodarilo otvoriť.');
    }
  }

  Future<void> _doneHighlight(WishlistWebItem item) async {
    if (!_animated.add(item.itemId)) return;
    try {
      await _controller.acknowledge(item);
    } catch (_) {
      /* Do not hide pending event on the server. */
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _controller,
    builder: (context, _) {
      final palette = AppSurfacePalette.of(context);
      final items = _controller.items.toList()
        ..sort((a, b) {
          final initial = widget.initialItemId;
          if (initial != null) {
            if (a.itemId == initial && b.itemId != initial) return -1;
            if (b.itemId == initial && a.itemId != initial) return 1;
          }
          const rank = {
            'green': 0,
            'amber': 1,
            'red': 2,
            'unknown': 3,
            'neutral': 4,
          };
          final order = (rank[a.effectiveStatus] ?? 4).compareTo(
            rank[b.effectiveStatus] ?? 4,
          );
          return order == 0
              ? (b.checkedAt ?? 0).compareTo(a.checkedAt ?? 0)
              : order;
        });
      _animated.removeWhere(
        (id) => !items.any((item) => item.itemId == id && item.highlight),
      );
      return Scaffold(
        backgroundColor: palette.bgBottom,
        appBar: AppBar(
          title: Text('Wishlist', style: palette.titleLarge),
          backgroundColor: palette.bgTop,
          foregroundColor: palette.textPrimary,
          actions: [
            if (widget.showCatalog &&
                ShoppingUiFeatureFlags.mayExposeWishlistV2)
              IconButton(
                icon: const Icon(Icons.inventory_2_outlined),
                tooltip: 'Katalógový wishlist',
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => ShoppingWishlistV2Screen(
                      service: ShoppingWishlistV2Service(),
                    ),
                  ),
                ),
              ),
            IconButton(
              key: const Key('wishlist-add-link'),
              icon: const Icon(Icons.add_link),
              tooltip: 'Pridať odkaz',
              onPressed: _controller.available && !_adding ? _add : null,
            ),
          ],
        ),
        body: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [palette.bgTop, palette.bgMid, palette.bgBottom],
            ),
          ),
          child: RefreshIndicator(
            onRefresh: () => _controller.load(force: true),
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 24),
              children: [
                Text(
                  'Tvoje obľúbené kúsky na jednom mieste.',
                  style: TextStyle(color: palette.textSecondary),
                ),
                const SizedBox(height: 12),
                if (_adding) const LinearProgressIndicator(),
                if (!_controller.available)
                  Text(
                    'Pre wishlist sa prihlás.',
                    style: TextStyle(color: palette.textPrimary),
                  )
                else if (_controller.loading && items.isEmpty)
                  const Center(child: CircularProgressIndicator())
                else if (_controller.error != null)
                  Text(
                    wishlistError(_controller.error!),
                    style: TextStyle(color: palette.textSecondary),
                  ),
                if (items.isEmpty &&
                    widget.showCatalog &&
                    ShoppingUiFeatureFlags.mayExposeMarketplace)
                  const MarketplaceDemoWishlistSection(),
                if (_controller.available &&
                    items.isEmpty &&
                    !_controller.loading &&
                    _controller.error == null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 32),
                    child: Column(
                      children: [
                        Icon(
                          Icons.favorite_border_rounded,
                          size: 48,
                          color: palette.accent,
                        ),
                        const SizedBox(height: 12),
                        if (_adding) const LinearProgressIndicator(),
                        Text(
                          'Zatiaľ nemáš uložený reálny produkt.',
                          style: palette.titleMedium,
                        ),
                        const SizedBox(height: 6),
                        Text(
                          ShoppingUiFeatureFlags.mayExposeMarketplace
                              ? 'Vlož odkaz z obchodu alebo si ulož kúsok srdiečkom v Markete či v chate.'
                              : 'Vlož odkaz z obchodu alebo si ulož odporúčaný kúsok srdiečkom v chate.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: palette.textSecondary),
                        ),
                        const SizedBox(height: 12),
                        if (_adding) const LinearProgressIndicator(),
                        FilledButton.icon(
                          onPressed: _adding ? null : _add,
                          icon: const Icon(Icons.add_link),
                          label: const Text('Pridať odkaz'),
                        ),
                      ],
                    ),
                  ),
                if (widget.initialItemId != null &&
                    !_controller.loading &&
                    items.every((i) => i.itemId != widget.initialItemId))
                  Text(
                    'Produkt z upozornenia už nie je vo wishliste.',
                    style: TextStyle(color: palette.textSecondary),
                  ),
                for (final item in items)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _WishlistRow(
                      key: ValueKey('wishlist-row-${item.itemId}'),
                      item: item,
                      busy: _controller.busy(item.itemId),
                      animate:
                          item.highlight &&
                          item.effectiveStatus == 'green' &&
                          !_animated.contains(item.itemId),
                      notificationTarget: item.itemId == widget.initialItemId,
                      onAnimationEnd: () => _doneHighlight(item),
                      onEdit: () => _edit(item),
                      onRemove: () => _remove(item),
                      onOpen: () => _open(item),
                      onRefresh: () => _refresh(item),
                    ),
                  ),
                if (items.isNotEmpty &&
                    widget.showCatalog &&
                    ShoppingUiFeatureFlags.mayExposeMarketplace)
                  const MarketplaceDemoWishlistSection(),
                if (items.isNotEmpty)
                  Text(
                    'Potiahni nadol pre načítanie posledných údajov. Zvonček kontroluje podmienky aj pri zatvorenej appke.',
                    style: TextStyle(
                      color: palette.textSecondary,
                      fontSize: 12,
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
    },
  );
}

class _WishlistRow extends StatelessWidget {
  const _WishlistRow({
    super.key,
    required this.item,
    required this.busy,
    required this.animate,
    required this.notificationTarget,
    required this.onAnimationEnd,
    required this.onEdit,
    required this.onRemove,
    required this.onOpen,
    required this.onRefresh,
  });
  final WishlistWebItem item;
  final bool busy, animate, notificationTarget;
  final VoidCallback onAnimationEnd, onEdit, onRemove, onOpen, onRefresh;

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final state = item.effectiveStatus;
    final color = switch (state) {
      'green' =>
        palette.isLight ? const Color(0xFF287848) : const Color(0xFF72D39A),
      'amber' =>
        palette.isLight ? const Color(0xFF9A690F) : const Color(0xFFF0C66A),
      'red' =>
        palette.isLight ? const Color(0xFFAA4343) : const Color(0xFFED8989),
      _ => palette.textSecondary,
    };
    final muted = TextStyle(
      color: palette.textSecondary,
      fontSize: 12,
      height: 1.35,
    );
    final main = TextStyle(
      color: palette.textPrimary,
      fontSize: 14,
      height: 1.3,
    );
    return TweenAnimationBuilder<double>(
      key: ValueKey('wishlist-highlight-${item.itemId}-${animate}'),
      tween: Tween(begin: animate ? 1 : 0, end: 0),
      duration: animate && !MediaQuery.disableAnimationsOf(context)
          ? const Duration(milliseconds: 1100)
          : Duration.zero,
      onEnd: animate ? onAnimationEnd : null,
      builder: (context, value, child) => Container(
        decoration: BoxDecoration(
          color: Color.alphaBlend(
            color.withValues(
              alpha: state == 'neutral' || state == 'unknown' ? .015 : .055,
            ),
            palette.surfaceElevated,
          ),
          borderRadius: BorderRadius.circular(15),
          border: Border.all(
            color: (notificationTarget ? palette.accent : color).withValues(
              alpha: state == 'neutral' ? .24 : .75,
            ),
            width: notificationTarget ? 2 : 1.25,
          ),
          boxShadow: value > 0
              ? [
                  BoxShadow(
                    color: color.withValues(alpha: value * .38),
                    blurRadius: 19 * value,
                    spreadRadius: 2 * value,
                  ),
                ]
              : null,
        ),
        child: child,
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 8, 6),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                PartnerProductThumbnail(
                  store: item.store,
                  imageUrl: item.imageUrl,
                  width: 87,
                  height: 100,
                ),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        item.name,
                        style: main.copyWith(fontWeight: FontWeight.w700),
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                      ),
                      Text(
                        [
                          item.store,
                          if (item.color != null) item.color!,
                        ].join(' · '),
                        style: muted,
                      ),
                      const SizedBox(height: 5),
                      Text(
                        item.priceMinor == null
                            ? 'Cena neoverená'
                            : '${wishlistEuro(item.priceMinor!)}${item.isStale ? ' (posledná známa)' : ''}',
                        style: main.copyWith(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  key: ValueKey('wishlist-bell-${item.itemId}'),
                  onPressed: busy ? null : onEdit,
                  tooltip: item.enabled
                      ? 'Upraviť sledovanie'
                      : 'Zapnúť sledovanie',
                  icon: Icon(
                    item.enabled
                        ? Icons.notifications_active_outlined
                        : Icons.notifications_off_outlined,
                    color: item.enabled
                        ? palette.accent
                        : palette.textSecondary,
                  ),
                ),
              ],
            ),
            Padding(
              padding: const EdgeInsets.only(top: 9, bottom: 3),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (item.targetPriceMinor != null)
                    _condition(
                      context,
                      isSize: false,
                      value: wishlistEuro(item.targetPriceMinor!),
                      state: item.enabled
                          ? (item.isStale ? 'unknown' : item.priceState)
                          : 'off',
                      style: main,
                    ),
                  if (item.size != null)
                    _condition(
                      context,
                      isSize: true,
                      value: item.size!,
                      state: item.enabled
                          ? (item.isStale ? 'unknown' : item.sizeState)
                          : 'off',
                      style: main,
                    ),
                  if (!item.enabled)
                    Text(
                      'Sledovanie vypnuté',
                      key: ValueKey('wishlist-status-${item.itemId}'),
                      style: muted,
                    ),
                ],
              ),
            ),
            if (item.pollingSuspended)
              Padding(
                padding: const EdgeInsets.only(top: 5, bottom: 3),
                child: Text(
                  'Obchod zatiaľ neumožňuje automatické overenie. Skús neskôr aktualizovať ručne.',
                  key: ValueKey('wishlist-polling-suspended-${item.itemId}'),
                  style: muted,
                ),
              ),
            if (item.checkedAt != null)
              Text(
                'Overené: ${_timestamp(item.checkedAt!)}${item.isStale ? ' · posledná kontrola sa nepodarila' : ''}',
                style: muted,
              )
            else
              Text(
                item.previewOnly
                    ? 'Náhľad z chatu · údaje neoverené'
                    : 'Údaje z obchodu zatiaľ neoverené.',
                style: muted,
              ),
            Row(
              children: [
                Expanded(
                  child: TextButton.icon(
                    key: ValueKey('wishlist-open-${item.itemId}'),
                    onPressed: onOpen,
                    style: TextButton.styleFrom(
                      foregroundColor: palette.accent,
                      alignment: Alignment.centerLeft,
                      padding: const EdgeInsets.symmetric(horizontal: 0),
                    ),
                    icon: const Icon(Icons.open_in_new, size: 15),
                    label: const Text(
                      'Pozrieť v obchode',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
                if (busy)
                  const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                else
                  IconButton(
                    key: ValueKey('wishlist-refresh-${item.itemId}'),
                    onPressed: onRefresh,
                    tooltip: 'Znova overiť produkt',
                    icon: Icon(Icons.refresh, color: palette.textSecondary),
                  ),
                IconButton(
                  key: ValueKey('wishlist-remove-${item.itemId}'),
                  onPressed: busy ? null : onRemove,
                  tooltip: 'Odstrániť',
                  icon: Icon(
                    Icons.delete_outline,
                    color: palette.textSecondary,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  static Widget _condition(
    BuildContext context, {
    required String value,
    required String state,
    required TextStyle style,
    required bool isSize,
  }) {
    final palette = AppSurfacePalette.of(context);
    final color = switch (state) {
      'met' =>
        palette.isLight ? const Color(0xFF287848) : const Color(0xFF72D39A),
      'unmet' =>
        palette.isLight ? const Color(0xFFAA4343) : const Color(0xFFED8989),
      _ => palette.textSecondary,
    };
    final label = isSize
        ? switch (state) {
            'met' => 'Veľkosť $value je skladom',
            'unmet' => 'Veľkosť $value nie je skladom',
            'off' => 'Zvolená veľkosť: $value',
            _ => 'Veľkosť $value: dostupnosť neoverená',
          }
        : switch (state) {
            'met' => 'Cena je v limite $value',
            'unmet' => 'Cena je nad limitom $value',
            'off' => 'Cieľová cena: $value',
            _ => 'Cena do $value: zatiaľ neoverená',
          };
    return Padding(
      padding: const EdgeInsets.only(bottom: 3),
      child: Row(
        children: [
          Icon(
            switch (state) {
              'met' => Icons.check_circle_outline,
              'unmet' => Icons.cancel_outlined,
              'off' => Icons.radio_button_unchecked,
              _ => Icons.help_outline,
            },
            size: 15,
            color: color,
          ),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              label,
              style: style.copyWith(
                color: color,
                fontSize: 13,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }

  static String _timestamp(int ms) {
    final date = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
    return '${date.day}. ${date.month}. ${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
  }
}

class _UrlEditor extends StatefulWidget {
  const _UrlEditor();
  @override
  State<_UrlEditor> createState() => _UrlEditorState();
}

class _UrlEditorState extends State<_UrlEditor> {
  final _text = TextEditingController();
  String? _error;
  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _submit() {
    final url = _text.text.trim();
    final parsed = Uri.tryParse(url);
    if (parsed == null ||
        parsed.scheme != 'https' ||
        !parsed.hasAuthority ||
        parsed.userInfo.isNotEmpty) {
      setState(
        () => _error = 'Vlož platný odkaz https:// na konkrétny produkt.',
      );
      return;
    }
    Navigator.pop(context, url);
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        18,
        20,
        20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Pridať odkaz', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 10),
          const Text(
            'Podporované testovacie obchody: Reserved, H&M, Sportisimo, Decathlon. Skopíruj odkaz konkrétnej farebnej varianty.',
          ),
          const SizedBox(height: 10),
          TextField(
            key: const Key('wishlist-url-input'),
            controller: _text,
            keyboardType: TextInputType.url,
            autocorrect: false,
            autofocus: true,
            decoration: InputDecoration(
              labelText: 'Odkaz na produkt',
              hintText: 'https://…',
              errorText: _error,
            ),
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: 16),
          FilledButton(
            key: const Key('wishlist-url-save'),
            onPressed: _submit,
            child: const Text('Pridať do wishlistu'),
          ),
        ],
      ),
    ),
  );
}

class _TrackingInput {
  const _TrackingInput({
    required this.price,
    required this.size,
    required this.enabled,
  });
  final int? price;
  final String? size;
  final bool enabled;
}

class _TrackingEditor extends StatefulWidget {
  const _TrackingEditor({required this.item});
  final WishlistWebItem item;
  @override
  State<_TrackingEditor> createState() => _TrackingEditorState();
}

class _TrackingEditorState extends State<_TrackingEditor> {
  late final TextEditingController _price;
  late final TextEditingController _size;
  late bool _enabled;
  String? _error;
  @override
  void initState() {
    super.initState();
    final value = widget.item.targetPriceMinor;
    _price = TextEditingController(
      text: value == null
          ? ''
          : (value / 100).toStringAsFixed(2).replaceAll('.', ','),
    );
    _size = TextEditingController(text: widget.item.size ?? '');
    _enabled = true;
  }

  @override
  void dispose() {
    _price.dispose();
    _size.dispose();
    super.dispose();
  }

  void _save() {
    final raw = _price.text.trim().replaceAll(',', '.');
    final size = _size.text.trim().toUpperCase();
    final valid =
        raw.isEmpty || RegExp(r'^\d{1,6}(?:\.\d{1,2})?$').hasMatch(raw);
    final amount = raw.isEmpty ? null : (double.tryParse(raw) ?? 0) * 100;
    if (_enabled &&
        (!valid ||
            (amount != null && amount <= 0) ||
            size.length > 32 ||
            (amount == null && size.isEmpty))) {
      setState(() => _error = 'Zadaj platnú cenu alebo veľkosť, prípadne obe.');
      return;
    }
    Navigator.pop(
      context,
      _TrackingInput(
        price: _enabled ? amount?.round() : widget.item.targetPriceMinor,
        size: _enabled ? (size.isEmpty ? null : size) : widget.item.size,
        enabled: _enabled,
      ),
    );
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        18,
        20,
        20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Sledovať produkt',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            Text(widget.item.name),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Upozornenia'),
              value: _enabled,
              onChanged: (value) => setState(() => _enabled = value),
            ),
            TextField(
              key: const Key('wishlist-price-input'),
              enabled: _enabled,
              controller: _price,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: const InputDecoration(
                labelText: 'Maximálna cena (€)',
                hintText: '10,00',
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              key: const Key('wishlist-size-input'),
              enabled: _enabled,
              controller: _size,
              textCapitalization: TextCapitalization.characters,
              decoration: const InputDecoration(
                labelText: 'Veľkosť',
                hintText: 'S alebo 42',
              ),
            ),
            if (widget.item.knownSizes.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final size in widget.item.knownSizes)
                      ActionChip(
                        label: Text(size),
                        onPressed: _enabled
                            ? () => setState(() => _size.text = size)
                            : null,
                      ),
                  ],
                ),
              ),
            const SizedBox(height: 10),
            const Text(
              'Stačí zadať cenu alebo veľkosť. Upozorníme ťa, keď cena dosiahne tvoj limit alebo bude veľkosť skladom.',
            ),
            if (_error != null)
              Text(
                _error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('wishlist-tracking-save'),
              onPressed: _save,
              child: Text(_enabled ? 'Zapnúť sledovanie' : 'Vypnúť sledovanie'),
            ),
          ],
        ),
      ),
    ),
  );
}
