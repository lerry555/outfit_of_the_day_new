import 'dart:async';
import 'dart:collection';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import '../app/app_appearance.dart';

import '../utils/wardrobe_disk_image.dart';
import 'wardrobe_processing_spinner.dart';

/// One real wardrobe item rendered by [WardrobeArcCoverFlow].
///
/// The caller owns navigation and destructive actions. This keeps the visual
/// component reusable for every wardrobe category without duplicating its data
/// or permission rules.
class WardrobeArcCoverFlowItem {
  final String id;
  final String title;
  final String subtitle;
  final String? imageUrl;
  final bool usesTransparentCutout;
  final bool preparingCatalog;
  final bool catalogFailed;
  final VoidCallback onOpen;
  final VoidCallback onLongPress;

  const WardrobeArcCoverFlowItem({
    required this.id,
    required this.title,
    required this.subtitle,
    required this.imageUrl,
    required this.usesTransparentCutout,
    this.preparingCatalog = false,
    this.catalogFailed = false,
    required this.onOpen,
    required this.onLongPress,
  });
}

/// Bounded, page-snapping physics for the Wardrobe arc.
///
/// A flick may pass up to three pieces, then settles through a gentle spring.
/// The cap prevents an accidental high-velocity gesture from spinning through
/// an unbounded number of wardrobe items.
class WardrobeArcCoverFlowPhysics extends PageScrollPhysics {
  static const double maxFlingItems = 3;
  static const double _mediumFlickVelocity = 720;
  static const double _fastFlickVelocity = 1550;

  const WardrobeArcCoverFlowPhysics({super.parent});

  @override
  WardrobeArcCoverFlowPhysics applyTo(ScrollPhysics? ancestor) {
    return WardrobeArcCoverFlowPhysics(parent: buildParent(ancestor));
  }

  @override
  SpringDescription get spring =>
      const SpringDescription(mass: 0.9, stiffness: 220, damping: 24);

  /// Converts the actual horizontal [DragEndDetails.velocity] into a bounded
  /// item skip. A deliberate slow drag still moves one item; a medium/fast
  /// flick moves two/three respectively. Negative x is a leftward gesture,
  /// which advances the carousel page.
  static int targetPageForDragEnd({
    required double currentPage,
    required DragEndDetails details,
    required double dragDistance,
  }) {
    final velocity = details.velocity.pixelsPerSecond.dx;
    final signedMotion = velocity.abs() >= 40 ? velocity : dragDistance;
    if (signedMotion.abs() < 12) return currentPage.round();

    final speed = velocity.abs();
    final skip = speed >= _fastFlickVelocity
        ? 3
        : speed >= _mediumFlickVelocity
        ? 2
        : 1;
    // A drag to the left reveals the page with the next item.
    final pageDirection = signedMotion.isNegative ? 1 : -1;
    return currentPage.round() + pageDirection * skip;
  }

  static int cyclicItemIndex(int page, int itemCount) {
    if (itemCount <= 0) return 0;
    final remainder = page % itemCount;
    return remainder < 0 ? remainder + itemCount : remainder;
  }

  @override
  Simulation? createBallisticSimulation(
    ScrollMetrics position,
    double velocity,
  ) {
    if (position.viewportDimension <= 0) {
      return super.createBallisticSimulation(position, velocity);
    }

    final viewportFraction = position is PageMetrics
        ? position.viewportFraction
        : 1.0;
    final pageExtent = position.viewportDimension * viewportFraction;
    final currentPage = position.pixels / pageExtent;
    final targetPage = targetPageForDragEnd(
      currentPage: currentPage,
      details: DragEndDetails(
        velocity: Velocity(pixelsPerSecond: Offset(velocity, 0)),
        primaryVelocity: velocity,
      ),
      // ScrollPhysics does not receive the original drag displacement. The
      // nonzero ballistic velocity is enough here; pointer handling below
      // supplies the precise distance for a slow release.
      dragDistance: velocity.sign * 12,
    ).toDouble();
    final targetPixels = (targetPage * pageExtent)
        .clamp(position.minScrollExtent, position.maxScrollExtent)
        .toDouble();

    if ((targetPixels - position.pixels).abs() <
            toleranceFor(position).distance &&
        velocity.abs() < toleranceFor(position).velocity) {
      return null;
    }

    return ScrollSpringSimulation(
      spring,
      position.pixels,
      targetPixels,
      velocity.clamp(-8500, 8500).toDouble(),
      tolerance: toleranceFor(position),
    );
  }
}

/// Returns the small, cyclic cache window used by Cover Flow. The initial
/// window contains the active garment and both nearest neighbours; while the
/// user moves we add just one look-ahead image in the current direction.
List<int> wardrobeCoverFlowPreloadIndexes({
  required int itemCount,
  required int centerIndex,
  int direction = 0,
}) {
  if (itemCount <= 0) return const <int>[];
  int normalize(int value) =>
      WardrobeArcCoverFlowPhysics.cyclicItemIndex(value, itemCount);
  final indexes = <int>{
    normalize(centerIndex),
    normalize(centerIndex - 1),
    normalize(centerIndex + 1),
  };
  if (direction != 0 && itemCount > 3) {
    indexes.add(normalize(centerIndex + (direction.isNegative ? -2 : 2)));
  }
  return indexes.toList(growable: false);
}

ImageProvider<Object> wardrobeCoverFlowImageProvider(String url) {
  // This exact provider is shared by Image and precacheImage. ResizeImage has
  // stable equality, so rebuilds reuse Flutter's in-memory decoded image.
  return ResizeImage(wardrobeDiskImage(url), width: 720, allowUpscaling: false);
}

/// Converts an actual page-scroll delta into the approved, bounded 35% fabric
/// impulse. A small floor keeps a real phone flick visible, while the caller's
/// decay controller returns the garment to rest immediately afterwards.
double wardrobeCoverFlowWindStrengthForScrollDelta(double scrollDelta) {
  final magnitude = scrollDelta.abs();
  if (magnitude <= 0) return 0;
  return (0.075 + magnitude / 16 * 0.35).clamp(0.0, 0.35).toDouble();
}

/// A cyclic, gesture-driven wardrobe Cover Flow.
///
/// Only a narrow neighborhood of pages is built by [PageView]. The centered
/// garment occupies its own visual lane, while side garments follow a shallow
/// 3D arc without being hidden behind it. For alpha cutouts, a small GPU mesh
/// applies fabric-only wind to the lower part of the image. Opaque images use
/// the same geometry but deliberately skip that mesh: moving a white JPEG
/// canvas would not constitute background removal.
class WardrobeArcCoverFlow extends StatefulWidget {
  final List<WardrobeArcCoverFlowItem> items;
  final String resetKey;
  final int initialItemIndex;
  final bool extendGlassToFooter;
  final bool showCaption;

  const WardrobeArcCoverFlow({
    super.key,
    required this.items,
    required this.resetKey,
    this.initialItemIndex = 0,
    this.extendGlassToFooter = false,
    this.showCaption = true,
  });

  @override
  State<WardrobeArcCoverFlow> createState() => _WardrobeArcCoverFlowState();
}

class _WardrobeArcCoverFlowState extends State<WardrobeArcCoverFlow>
    with SingleTickerProviderStateMixin {
  static const int _cycleAnchor = 10000;

  late PageController _controller;
  late AnimationController _windDecay;
  String _lastResetKey = '';
  double _windStrength = 0;
  double _windDirection = 1;
  double _windPhase = 0;
  _ArcDragSample? _dragStart;
  _ArcDragSample? _previousDragSample;
  _ArcDragSample? _latestDragSample;
  bool _manualSettleScheduled = false;
  int _preloadEpoch = 0;
  int? _lastObservedPage;

  int get _itemCount => widget.items.length;

  int _pageForItem(int itemIndex) {
    if (_itemCount <= 1) return 0;
    final anchor = _cycleAnchor - (_cycleAnchor % _itemCount);
    return anchor + itemIndex.clamp(0, _itemCount - 1);
  }

  @override
  void initState() {
    super.initState();
    _lastResetKey = widget.resetKey;
    _controller = PageController(
      initialPage: _pageForItem(widget.initialItemIndex),
      viewportFraction: 0.50,
    );
    _lastObservedPage = _controller.initialPage;
    _windDecay =
        AnimationController(
          vsync: this,
          duration: const Duration(milliseconds: 520),
        )..addListener(() {
          if (mounted && _windStrength > 0) setState(() {});
        });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _schedulePreload(_controller.initialPage);
  }

  @override
  void didUpdateWidget(covariant WardrobeArcCoverFlow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_lastResetKey == widget.resetKey || _itemCount == 0) return;
    _lastResetKey = widget.resetKey;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_controller.hasClients) return;
      _windDecay.stop();
      _windStrength = 0;
      _windPhase = 0;
      final page = _pageForItem(widget.initialItemIndex);
      _lastObservedPage = page;
      _controller.jumpToPage(page);
      _schedulePreload(page);
    });
  }

  @override
  void dispose() {
    _windDecay.dispose();
    _controller.dispose();
    super.dispose();
  }

  int _itemIndexForPage(int page) =>
      WardrobeArcCoverFlowPhysics.cyclicItemIndex(page, _itemCount);

  void _schedulePreload(int page, {int direction = 0}) {
    if (_itemCount == 0) return;
    final epoch = ++_preloadEpoch;
    final indexes = wardrobeCoverFlowPreloadIndexes(
      itemCount: _itemCount,
      centerIndex: _itemIndexForPage(page),
      direction: direction,
    );
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted || epoch != _preloadEpoch) return;
      for (final index in indexes) {
        if (!mounted || epoch != _preloadEpoch) return;
        final item = widget.items[index];
        final url = item.imageUrl?.trim() ?? '';
        if (url.isEmpty) continue;
        final provider = wardrobeCoverFlowImageProvider(url);
        if (item.usesTransparentCutout) {
          await _preloadGarmentLighting(provider, context);
        } else {
          await precacheImage(provider, context, onError: (_, _) {});
        }
      }
    });
  }

  void _onPageChanged(int page) {
    final previous = _lastObservedPage;
    _lastObservedPage = page;
    _schedulePreload(
      page,
      direction: previous == null || page == previous ? 0 : page - previous,
    );
  }

  void _onPointerDown(PointerDownEvent event) {
    final sample = _ArcDragSample(event.position, event.timeStamp);
    _dragStart = sample;
    _previousDragSample = sample;
    _latestDragSample = sample;
  }

  void _onPointerMove(PointerMoveEvent event) {
    if (_dragStart == null) return;
    _previousDragSample = _latestDragSample;
    _latestDragSample = _ArcDragSample(event.position, event.timeStamp);
  }

  void _onPointerUp(PointerUpEvent event, bool reducedMotion) {
    final start = _dragStart;
    final latest = _latestDragSample;
    final previous = _previousDragSample;
    _dragStart = null;
    _latestDragSample = null;
    _previousDragSample = null;
    if (start == null || latest == null || _manualSettleScheduled) return;

    final end = _ArcDragSample(event.position, event.timeStamp);
    final velocityStart = previous ?? start;
    final duration = end.timeStamp - velocityStart.timeStamp;
    final durationSeconds = math.max(duration.inMicroseconds / 1000000, 0.001);
    final velocity =
        (end.position.dx - velocityStart.position.dx) / durationSeconds;
    final dragDistance = end.position.dx - start.position.dx;
    if (dragDistance.abs() < 12 && velocity.abs() < 40) return;

    _manualSettleScheduled = true;
    // Listener receives raw pointer events without competing with PageView's
    // drag recognizer. Waiting one frame lets Flutter process its real
    // DragEndDetails first, then this velocity-aware target replaces the
    // default one-page ballistic destination.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _manualSettleScheduled = false;
      if (!mounted || !_controller.hasClients || reducedMotion) return;
      final currentPage =
          _controller.page ?? _controller.initialPage.toDouble();
      final target = WardrobeArcCoverFlowPhysics.targetPageForDragEnd(
        currentPage: currentPage,
        details: DragEndDetails(
          velocity: Velocity(pixelsPerSecond: Offset(velocity, 0)),
          primaryVelocity: velocity,
        ),
        dragDistance: dragDistance,
      );
      if (target == currentPage.round()) return;
      final skipped = (target - currentPage.round()).abs();
      _controller.animateToPage(
        target,
        duration: Duration(milliseconds: 250 + skipped * 70),
        curve: Curves.easeOutCubic,
      );
    });
  }

  void _selectPage(int page, bool reducedMotion) {
    if (!_controller.hasClients) return;
    if (reducedMotion) {
      _controller.jumpToPage(page);
      return;
    }
    _controller.animateToPage(
      page,
      duration: const Duration(milliseconds: 360),
      curve: Curves.easeOutCubic,
    );
  }

  bool _onScrollNotification(
    ScrollNotification notification,
    bool reducedMotion,
  ) {
    if (reducedMotion || notification is! ScrollUpdateNotification) {
      return false;
    }
    final signedDelta = notification.scrollDelta ?? 0;
    if (signedDelta == 0) return false;
    // 35% is the approved fabric-motion intensity. The value is bounded and
    // then decays after the scroll settles. The prior /34 mapping was too
    // weak for normal Android frame deltas, so the mesh was effectively still.
    _windStrength = math.max(
      _windStrength * 0.72,
      wardrobeCoverFlowWindStrengthForScrollDelta(signedDelta),
    );
    _windDirection = signedDelta.isNegative ? -1 : 1;
    _windPhase += _windDirection * math.min(signedDelta.abs() / 42, 0.7);
    _windDecay
      ..stop()
      ..value = 0
      ..forward();
    return false;
  }

  @override
  Widget build(BuildContext context) {
    if (_itemCount == 0) {
      return Center(
        child: Text(
          'V tejto kategórii zatiaľ nič nemáš.',
          style: TextStyle(color: WardrobeAppearance.of(context).muted),
        ),
      );
    }

    final reducedMotion = MediaQuery.of(context).disableAnimations;
    final visibleWind = reducedMotion
        ? 0.0
        : _windStrength * (1 - Curves.easeOut.transform(_windDecay.value));
    final visibleWindPhase =
        _windPhase + _windDirection * _windDecay.value * math.pi * 1.4;

    return LayoutBuilder(
      builder: (context, constraints) {
        final sceneWidth = constraints.maxWidth;
        final sceneHeight = constraints.maxHeight;
        final captionSpace = MediaQuery.textScalerOf(context).scale(33) + 10;
        // With the full surface visible, keep the clothes above the foreground
        // instead of letting the taller viewport push them against navigation.
        final glassFront = !widget.showCaption && widget.extendGlassToFooter
            ? .66
            : sceneHeight > 0
            ? (1 - captionSpace / sceneHeight).clamp(.53, .855).toDouble()
            : .855;
        final lowerOffset = widget.extendGlassToFooter ? .047 : 0.0;
        final hemOnCard = (glassFront - .20 + lowerOffset) / .78;
        final palette = WardrobeAppearance.of(context);
        return Stack(
          alignment: Alignment.center,
          children: [
            Positioned.fill(
              child: IgnorePointer(
                child: RepaintBoundary(
                  child: CustomPaint(
                    painter: WardrobeGlassStagePainter(
                      palette,
                      frontFraction: glassFront,
                      extendsToFooter: widget.extendGlassToFooter,
                    ),
                  ),
                ),
              ),
            ),
            NotificationListener<ScrollNotification>(
              onNotification: (notification) =>
                  _onScrollNotification(notification, reducedMotion),
              child: Listener(
                onPointerDown: _onPointerDown,
                onPointerMove: _onPointerMove,
                onPointerUp: (event) => _onPointerUp(event, reducedMotion),
                child: PageView.builder(
                  controller: _controller,
                  clipBehavior: Clip.none,
                  physics: _itemCount == 1
                      ? const NeverScrollableScrollPhysics()
                      : const WardrobeArcCoverFlowPhysics(),
                  itemCount: _itemCount == 1 ? 1 : 20000,
                  onPageChanged: _onPageChanged,
                  itemBuilder: (context, pageIndex) {
                    final item = widget.items[_itemIndexForPage(pageIndex)];
                    return AnimatedBuilder(
                      animation: _controller,
                      builder: (context, _) {
                        final currentPage = _controller.hasClients
                            ? (_controller.page ??
                                  _controller.initialPage.toDouble())
                            : _controller.initialPage.toDouble();
                        final rawOffset = pageIndex - currentPage;
                        final offset = rawOffset.clamp(-1.25, 1.25).toDouble();
                        final distance = rawOffset.abs();
                        if (distance > 1.25) return const SizedBox.expand();

                        final scale = (1 - distance * 0.30)
                            .clamp(0.64, 1.0)
                            .toDouble();
                        // PageView's viewportFraction positions the neighboring
                        // pages along the arc. This tiny nudge keeps their edges
                        // separated without pushing them out of the viewport.
                        final x = offset * sceneWidth * 0.012;
                        final y = distance * distance * sceneHeight * 0.035;
                        final isCentered = distance < 0.28;
                        final matrix = Matrix4.identity()
                          ..setEntry(3, 2, reducedMotion ? 0 : 0.00125)
                          ..translate(x, reducedMotion ? 0.0 : y)
                          ..rotateY(reducedMotion ? 0.0 : -offset * 0.34)
                          ..scale(scale);
                        final garmentWidth =
                            sceneWidth *
                            (widget.extendGlassToFooter ? .63 : .50);

                        return Center(
                          child: Transform(
                            alignment: Alignment.center,
                            transform: matrix,
                            child: OverflowBox(
                              minWidth: garmentWidth,
                              maxWidth: garmentWidth,
                              minHeight: sceneHeight * .78,
                              maxHeight: sceneHeight * .78,
                              child: Semantics(
                                label: widget.showCaption ? null : item.title,
                                child: GestureDetector(
                                  behavior: HitTestBehavior.translucent,
                                  onTap: () => isCentered
                                      ? item.onOpen()
                                      : _selectPage(pageIndex, reducedMotion),
                                  onLongPress: item.onLongPress,
                                  child: RepaintBoundary(
                                    child: Stack(
                                      fit: StackFit.expand,
                                      children: [
                                        _CoverFlowGarmentImage(
                                          glowStrength: (1 - distance * .84)
                                              .clamp(.15, 1.0)
                                              .toDouble(),
                                          imageUrl: item.imageUrl,
                                          usesTransparentCutout:
                                              item.usesTransparentCutout,
                                          windStrength: isCentered
                                              ? visibleWind
                                              : 0,
                                          windPhase: isCentered
                                              ? visibleWindPhase
                                              : 0,
                                          glassHemFraction: hemOnCard,
                                        ),
                                        if (isCentered &&
                                            (item.preparingCatalog ||
                                                item.catalogFailed))
                                          Align(
                                            alignment: Alignment.topCenter,
                                            child: _CatalogStatusLabel(
                                              preparing: item.preparingCatalog,
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        );
                      },
                    );
                  },
                ),
              ),
            ),
            if (widget.extendGlassToFooter && _itemCount > 1)
              Align(
                alignment: const Alignment(0, .20),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 20),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      for (final direction in [-1, 1])
                        IconButton(
                          tooltip: direction < 0
                              ? 'Predchádzajúci kúsok'
                              : 'Nasledujúci kúsok',
                          onPressed: () {
                            if (!_controller.hasClients) return;
                            final page =
                                _controller.page?.round() ??
                                _controller.initialPage;
                            _selectPage(page + direction, reducedMotion);
                          },
                          style: IconButton.styleFrom(
                            foregroundColor: palette.text,
                            backgroundColor: palette.surface.withValues(
                              alpha: .85,
                            ),
                            side: BorderSide(color: palette.accent, width: .8),
                            minimumSize: const Size.square(44),
                          ),
                          icon: Icon(
                            direction < 0
                                ? Icons.chevron_left
                                : Icons.chevron_right,
                            size: 19,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            if (widget.showCaption)
              IgnorePointer(
                child: Align(
                  alignment: const Alignment(0, 0.97),
                  child: AnimatedBuilder(
                    animation: _controller,
                    builder: (context, _) {
                      final page = _controller.hasClients
                          ? (_controller.page ??
                                _controller.initialPage.toDouble())
                          : _controller.initialPage.toDouble();
                      final item =
                          widget.items[_itemIndexForPage(page.round())];
                      return Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            item.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              color: widget.extendGlassToFooter
                                  ? WardrobeGlassStagePainter.ink
                                  : palette.text,
                              fontFamily: widget.extendGlassToFooter
                                  ? 'serif'
                                  : null,
                              fontWeight: FontWeight.w700,
                              fontSize: widget.extendGlassToFooter ? 19 : 15,
                            ),
                          ),
                          if (!widget.extendGlassToFooter &&
                              item.subtitle.trim().isNotEmpty)
                            Text(
                              item.subtitle,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: widget.extendGlassToFooter
                                    ? WardrobeGlassStagePainter.mutedInk
                                    : palette.muted,
                                fontWeight: FontWeight.w600,
                                fontSize: 12,
                              ),
                            ),
                        ],
                      );
                    },
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _CatalogStatusLabel extends StatelessWidget {
  const _CatalogStatusLabel({required this.preparing});
  final bool preparing;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: const BoxDecoration(
      color: Color(0xE6221D15),
      borderRadius: BorderRadius.all(Radius.circular(12)),
    ),
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (preparing) ...[
            const WardrobeProcessingSpinner(),
            const SizedBox(width: 6),
          ],
          Flexible(
            child: Text(
              preparing
                  ? 'Prebieha vytváranie katalógovej fotky'
                  : 'Katalógovú fotku sa nepodarilo vytvoriť',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white, fontSize: 11),
            ),
          ),
        ],
      ),
    ),
  );
}

class _ArcDragSample {
  final Offset position;
  final Duration timeStamp;

  const _ArcDragSample(this.position, this.timeStamp);
}

/// A single showroom surface, independent of the scrolling garment pages.
/// The caption remains on the existing theme backdrop below the glass edge.
@visibleForTesting
class WardrobeGlassStagePainter extends CustomPainter {
  const WardrobeGlassStagePainter(
    this.appearance, {
    this.frontFraction = .855,
    this.extendsToFooter = false,
  });

  final WardrobeAppearance appearance;
  final double frontFraction;
  final bool extendsToFooter;
  static const ink = Color(0xFF211E1C);
  static const mutedInk = Color(0xFF4F4944);

  static Color _glassTint(WardrobeAppearance appearance) =>
      switch (appearance.originalTheme?.id) {
        'emerald_luxe' => const Color(0xFF70BC9F),
        'petrol_coral' => const Color(0xFF69B7BF),
        _ => appearance.spotlight,
      };

  static Color floorFrontColor(WardrobeAppearance appearance) =>
      Color.lerp(const Color(0xFFF9F8F3), _glassTint(appearance), .34)!;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final accent = _glassTint(appearance);
    Color glass(double tint) =>
        Color.lerp(const Color(0xFFF9F8F3), accent, tint)!;
    final horizon =
        size.height * (frontFraction - .19 + (extendsToFooter ? .047 : 0));
    final front = size.height * (extendsToFooter ? 1 : frontFraction);
    final floor = Rect.fromLTRB(0, horizon, size.width, front);
    final wall = Rect.fromLTWH(0, 0, size.width, horizon);
    // Broad light on the wall, not a halo attached to a moving garment.
    if (!extendsToFooter)
      canvas.drawRect(
        wall,
        Paint()
          ..shader = RadialGradient(
            center: const Alignment(.12, .45),
            radius: .86,
            colors: [
              accent.withValues(alpha: appearance.isLight ? .13 : .21),
              accent.withValues(alpha: 0),
            ],
          ).createShader(wall),
      );
    if (!extendsToFooter && appearance.originalTheme?.glassTint != null) {
      final light = appearance.isLight ? .38 : .16;
      canvas.drawRect(
        wall,
        Paint()
          ..shader = LinearGradient(
            begin: const Alignment(-.6, -.55),
            end: const Alignment(.86, .8),
            colors: [
              Colors.transparent,
              Colors.white.withValues(alpha: light * .56),
              Colors.transparent,
              Colors.white.withValues(alpha: light),
              Colors.transparent,
            ],
            stops: const [0, .34, .58, .77, 1],
          ).createShader(wall),
      );
    }
    canvas.drawRect(
      floor,
      Paint()
        ..shader = ui.Gradient.linear(
          floor.topCenter,
          floor.bottomCenter,
          [
            glass(.62),
            glass(.27),
            extendsToFooter ? floorFrontColor(appearance) : glass(.48),
          ],
          const [0, .59, 1],
        ),
    );
    // A soft off-centre sheen gives the coloured sheet depth without adding
    // an outline or a bright rectangle around any individual item.
    canvas.drawRect(
      floor,
      Paint()
        ..shader = extendsToFooter
            ? RadialGradient(
                center: const Alignment(.37, -.60),
                radius: .76,
                colors: [
                  Colors.white.withValues(alpha: .28),
                  Colors.white.withValues(alpha: 0),
                ],
              ).createShader(floor)
            : ui.Gradient.linear(
                floor.topLeft,
                floor.bottomRight,
                [
                  Colors.white.withValues(alpha: .23),
                  Colors.white.withValues(alpha: 0),
                  Colors.white.withValues(alpha: .39),
                  Colors.white.withValues(alpha: .06),
                ],
                const [0, .32, .78, 1],
              ),
    );
    canvas.drawRect(
      Rect.fromLTRB(0, horizon, size.width, horizon + .65),
      Paint()..color = glass(.12).withValues(alpha: .75),
    );
    if (extendsToFooter) return;
    final edge = Rect.fromLTWH(0, front, size.width, 3.2);
    canvas.drawRect(
      edge,
      Paint()
        ..shader = ui.Gradient.linear(
          edge.topCenter,
          edge.bottomCenter,
          [glass(.06), glass(.54), Color.lerp(appearance.middle, accent, .5)!],
          const [0, .36, 1],
        ),
    );
  }

  @override
  bool shouldRepaint(covariant WardrobeGlassStagePainter oldDelegate) =>
      oldDelegate.frontFraction != frontFraction ||
      oldDelegate.extendsToFooter != extendsToFooter ||
      oldDelegate.appearance.originalTheme?.glassTint !=
          appearance.originalTheme?.glassTint ||
      _glassTint(oldDelegate.appearance) != _glassTint(appearance) ||
      oldDelegate.appearance.middle != appearance.middle ||
      oldDelegate.appearance.isLight != appearance.isLight;
}

class _CoverFlowGarmentImage extends StatelessWidget {
  final String? imageUrl;
  final bool usesTransparentCutout;
  final double windStrength;
  final double windPhase;
  final double glowStrength;
  final double glassHemFraction;

  const _CoverFlowGarmentImage({
    required this.imageUrl,
    required this.usesTransparentCutout,
    required this.windStrength,
    required this.windPhase,
    required this.glowStrength,
    required this.glassHemFraction,
  });

  @override
  Widget build(BuildContext context) {
    final url = imageUrl?.trim() ?? '';
    if (url.isEmpty) {
      return Center(
        child: Icon(
          Icons.image_not_supported_outlined,
          color: WardrobeAppearance.of(context).faint,
        ),
      );
    }

    final provider = wardrobeCoverFlowImageProvider(url);
    if (usesTransparentCutout) {
      return WardrobeWindMeshImage(
        provider: provider,
        windStrength: windStrength,
        windPhase: windPhase,
        glowStrength: glowStrength,
        glassHemFraction: glassHemFraction,
      );
    }

    // This is a truthful fallback. If the stored asset is opaque, its canvas
    // stays visible rather than being covered with a misleading UI mask.
    return Image(
      image: provider,
      fit: BoxFit.contain,
      filterQuality: FilterQuality.high,
      errorBuilder: (context, error, stackTrace) => Center(
        child: Icon(
          Icons.broken_image_outlined,
          color: WardrobeAppearance.of(context).faint,
        ),
      ),
    );
  }
}

/// Local mesh fallback for a transparent garment: the upper area stays pinned;
/// the lower rows receive a small phase-shifted displacement. This avoids a
/// whole-image horizontal stretch and keeps logos near the chest stable.
@visibleForTesting
class WardrobeWindMeshImage extends StatefulWidget {
  final ImageProvider provider;
  final double windStrength;
  final double windPhase;
  final double glowStrength;
  final double? glassHemFraction;
  final bool _thumbnail;

  final WardrobeLightingCache? lightingCache;

  const WardrobeWindMeshImage({
    super.key,
    this.lightingCache,
    required this.provider,
    required this.windStrength,
    required this.windPhase,
    required this.glowStrength,
    this.glassHemFraction,
  }) : _thumbnail = false;

  const WardrobeWindMeshImage.thumbnail({super.key, required this.provider})
    : windStrength = 0,
      windPhase = 0,
      glowStrength = 0,
      glassHemFraction = null,
      lightingCache = null,
      _thumbnail = true;

  @override
  State<WardrobeWindMeshImage> createState() => _WardrobeWindMeshImageState();
}

final _wardrobeLighting = WardrobeLightingCache();

/// Retain just the computed bounds, never decoded image handles or pixels.
/// Both the preloader and the renderer share any in-flight measurement.
@visibleForTesting
class WardrobeLightingCache {
  final _entries = LinkedHashMap<Object, Future<Rect?>>();
  final _ready = <Object, Rect?>{};

  bool isReady(Object key) => _ready.containsKey(key);
  Rect? boundsFor(Object key) => _ready[key];

  Future<Rect?> prepare(Object key, Future<Rect?> Function() measure) {
    final existing = _entries.remove(key);
    if (existing != null) {
      _entries[key] = existing;
      return existing;
    }
    late final Future<Rect?> entry;
    entry = Future<Rect?>.sync(measure).then(
      (bounds) {
        if (identical(_entries[key], entry)) _ready[key] = bounds;
        return bounds;
      },
      onError: (Object error, StackTrace stack) {
        // A transient readback error should not poison the cache.
        if (identical(_entries[key], entry)) _entries.remove(key);
        return null;
      },
    );
    _entries[key] = entry;
    while (_entries.length > 128) {
      final oldest = _entries.keys.first;
      _entries.remove(oldest);
      _ready.remove(oldest);
    }
    return entry;
  }
}

Future<void> _preloadGarmentLighting(
  ImageProvider<Object> provider,
  BuildContext context,
) async {
  if (_wardrobeLighting.isReady(provider)) {
    await precacheImage(provider, context, onError: (_, _) {});
    return;
  }
  final stream = provider.resolve(createLocalImageConfiguration(context));
  final done = Completer<void>();
  late final ImageStreamListener listener;
  listener = ImageStreamListener(
    (info, _) {
      stream.removeListener(listener);
      final prepared = _wardrobeLighting.prepare(
        provider,
        () => _measureSilhouette(info.image),
      );
      info.dispose();
      prepared.then((_) => done.complete());
    },
    onError: (_, _) {
      stream.removeListener(listener);
      done.complete();
    },
  );
  stream.addListener(listener);
  await done.future;
}

Future<Rect?> _measureSilhouette(ui.Image source) async {
  final image = source.clone();
  try {
    final rgba = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
    if (rgba == null) return null;
    var left = image.width;
    var top = image.height;
    var right = -1;
    var bottom = -1;
    for (var y = 0; y < image.height; y += 2) {
      for (var x = 0; x < image.width; x += 2) {
        if (rgba.getUint8((y * image.width + x) * 4 + 3) < 128) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    if (right <= left ||
        bottom <= top ||
        (left <= 1 &&
            top <= 1 &&
            right >= image.width - 2 &&
            bottom >= image.height - 2)) {
      return null;
    }
    return Rect.fromLTRB(
      left / image.width,
      top / image.height,
      (right + 1) / image.width,
      (bottom + 1) / image.height,
    );
  } finally {
    image.dispose();
  }
}

class _WardrobeWindMeshImageState extends State<WardrobeWindMeshImage> {
  ImageStream? _stream;
  ImageStreamListener? _listener;
  ImageInfo? _info;
  Rect? _alphaBounds;
  bool _ready = false;
  bool _failed = false;
  int _revision = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _resolve();
  }

  @override
  void didUpdateWidget(covariant WardrobeWindMeshImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.provider != widget.provider) _resolve();
  }

  void _resolve() {
    final provider = widget.provider;
    final next = provider.resolve(createLocalImageConfiguration(context));
    if (_stream?.key == next.key) return;
    if (_listener case final listener?) _stream?.removeListener(listener);
    final revision = ++_revision;
    _info?.dispose();
    _info = null;
    _alphaBounds = null;
    _ready = false;
    _failed = false;
    _stream = next;
    _listener = ImageStreamListener(
      (info, _) {
        final frameRevision = ++_revision;
        _info?.dispose();
        _info = info;
        final lighting = widget.lightingCache ?? _wardrobeLighting;
        if (lighting.isReady(provider)) {
          setState(() {
            _alphaBounds = lighting.boundsFor(provider);
            _ready = true;
          });
        } else {
          lighting.prepare(provider, () => _measureSilhouette(info.image)).then(
            (bounds) {
              if (!mounted || frameRevision != _revision || _stream != next)
                return;
              setState(() {
                _alphaBounds = bounds;
                _ready = true;
              });
            },
          );
        }
      },
      onError: (_, _) {
        if (!mounted || _stream != next || _revision != revision) return;
        setState(() => _failed = true);
      },
    );
    next.addListener(_listener!);
  }

  @override
  void dispose() {
    if (_listener case final listener?) _stream?.removeListener(listener);
    _info?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_failed) {
      return Center(
        child: Icon(
          Icons.broken_image_outlined,
          color: WardrobeAppearance.of(context).faint,
        ),
      );
    }
    final image = _info?.image;
    // Do not paint the cutout (or shift its position) before its lighting is
    // ready. A warm item has everything on its first visible frame.
    if (!_ready || image == null) return const SizedBox.expand();
    return CustomPaint(
      painter: WardrobeWindMeshPainter(
        image,
        widget.windStrength,
        widget.windPhase,
        WardrobeAppearance.of(context).spotlight,
        widget.glowStrength,
        _alphaBounds,
        glassHemFraction: widget.glassHemFraction,
        thumbnail: widget._thumbnail,
      ),
      child: const SizedBox.expand(),
    );
  }
}

@visibleForTesting
class WardrobeWindMeshPainter extends CustomPainter {
  final ui.Image image;
  final double strength;
  final double phase;

  final Color glowColor;
  final double glowStrength;
  final Rect? alphaBounds;
  final double? glassHemFraction;
  final bool thumbnail;

  bool get onGlassStage => glassHemFraction != null;

  const WardrobeWindMeshPainter(
    this.image,
    this.strength,
    this.phase,
    this.glowColor,
    this.glowStrength,
    this.alphaBounds, {
    this.glassHemFraction,
    this.thumbnail = false,
  });

  /// Fit the visible cutout, not the transparent margins in its PNG. A single
  /// scale preserves the shape; a short, wide shoe stays short and wide.
  Rect _fitSilhouette(Size source, Rect frame, Rect silhouette) {
    final visible = Rect.fromLTRB(
      silhouette.left * source.width,
      silhouette.top * source.height,
      silhouette.right * source.width,
      silhouette.bottom * source.height,
    );
    final scale = math.min(
      math.min(frame.width / visible.width, frame.height / visible.height),
      2.5 * math.min(frame.width / source.width, frame.height / source.height),
    );
    final center = glassHemFraction == null || thumbnail
        ? frame.center
        : Offset(frame.center.dx, frame.bottom - visible.height * scale / 2);
    return Rect.fromLTWH(
      center.dx - visible.center.dx * scale,
      center.dy - visible.center.dy * scale,
      source.width * scale,
      source.height * scale,
    );
  }

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty || (thumbnail && size.shortestSide <= 4)) return;
    final source = Size(image.width.toDouble(), image.height.toDouble());
    final stageBounds = onGlassStage ? alphaBounds : null;
    final scale = math.min(
      size.width / source.width,
      size.height / source.height,
    );
    final centered = Rect.fromCenter(
      center: size.center(
        alphaBounds == null ? Offset.zero : const Offset(0, -14),
      ),
      width: source.width * scale,
      height: source.height * scale,
    );
    final destination = thumbnail
        ? _fitSilhouette(
            source,
            Rect.fromLTRB(0, 0, size.width, size.height).deflate(2),
            alphaBounds ?? const Rect.fromLTWH(0, 0, 1, 1),
          )
        : stageBounds == null
        ? centered
        : _fitSilhouette(
            source,
            Rect.fromLTRB(
              size.width * .035,
              size.height * .055,
              size.width * .965,
              size.height * glassHemFraction!,
            ),
            stageBounds,
          );

    if (thumbnail) {
      canvas.save();
      canvas.clipRect(Offset.zero & size);
      canvas.drawImageRect(
        image,
        Offset.zero & source,
        destination,
        Paint()..filterQuality = FilterQuality.medium,
      );
      canvas.restore();
      return;
    }

    const columns = 6;
    const rows = 7;
    final positions = <Offset>[];
    final textureCoordinates = <Offset>[];
    final indices = <int>[];
    final maxOffset =
        (math.min(destination.width * 0.032, 10.0) * strength / 0.35)
            .toDouble();

    for (var y = 0; y <= rows; y++) {
      final v = y / rows;
      final fabricWeight = math.pow(v, 2.3).toDouble();
      for (var x = 0; x <= columns; x++) {
        final u = x / columns;
        final wave = math.sin(
          (u * math.pi * 2.3) + (v * math.pi * 0.8) + phase,
        );
        final xOffset = (wave * maxOffset * fabricWeight).toDouble();
        final yOffset =
            (math.cos(u * math.pi * 2 + phase * 0.7) *
                    maxOffset *
                    0.14 *
                    fabricWeight)
                .toDouble();
        positions.add(
          Offset(
            destination.left + destination.width * u + xOffset,
            destination.top + destination.height * v + yOffset,
          ),
        );
        textureCoordinates.add(Offset(source.width * u, source.height * v));
      }
    }

    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < columns; x++) {
        final topLeft = y * (columns + 1) + x;
        final topRight = topLeft + 1;
        final bottomLeft = topLeft + columns + 1;
        final bottomRight = bottomLeft + 1;
        indices.addAll([
          topLeft,
          bottomLeft,
          topRight,
          topRight,
          bottomLeft,
          bottomRight,
        ]);
      }
    }

    final vertices = ui.Vertices(
      ui.VertexMode.triangles,
      positions,
      textureCoordinates: textureCoordinates,
      indices: indices,
    );
    final shader = ui.ImageShader(
      image,
      TileMode.clamp,
      TileMode.clamp,
      Matrix4.identity().storage,
    );
    final bounds = alphaBounds;
    if (bounds != null && glowStrength > 0) {
      final silhouette = Rect.fromLTRB(
        destination.left + bounds.left * destination.width,
        destination.top + bounds.top * destination.height,
        destination.left + bounds.right * destination.width,
        destination.top + bounds.bottom * destination.height,
      );
      if (!onGlassStage) _paintFloorLight(canvas, silhouette);
      _paintGlassReflection(
        canvas,
        destination,
        silhouette,
        vertices,
        shader,
        depthLimit: glassHemFraction == null
            ? double.infinity
            : size.height * math.max(.03, .97 - glassHemFraction!),
      );
    }
    if (bounds != null && glowStrength > 0 && !onGlassStage) {
      // The exact same mesh and alpha as the photo; it follows the garment
      // even when the wind bends it. No rectangle or second image download.
      canvas.saveLayer(
        destination.inflate(31),
        Paint()..imageFilter = ui.ImageFilter.blur(sigmaX: 8, sigmaY: 8),
      );
      canvas.translate(-1.5, -2.0);
      canvas.drawVertices(
        vertices,
        BlendMode.srcOver,
        Paint()
          ..shader = shader
          ..colorFilter = ColorFilter.mode(
            glowColor.withValues(alpha: .58 * glowStrength),
            BlendMode.srcIn,
          ),
      );
      canvas.restore();
    }
    canvas.drawVertices(vertices, BlendMode.srcOver, Paint()..shader = shader);
  }

  void _paintGlassReflection(
    Canvas canvas,
    Rect destination,
    Rect silhouette,
    ui.Vertices vertices,
    ui.Shader shader, {
    required double depthLimit,
  }) {
    final depth = onGlassStage
        ? math.min(
            depthLimit,
            math.min(silhouette.height * .36, destination.height * .115),
          )
        : (silhouette.height * .18).clamp(12.0, 25.0).toDouble();
    final surface = silhouette.bottom + 1.5;
    final area = Rect.fromLTRB(
      destination.left - 10,
      surface,
      destination.right + 10,
      surface + depth,
    );
    canvas.save();
    canvas.clipRect(area, doAntiAlias: false);
    canvas.saveLayer(area, Paint());
    canvas.save();
    // Flip the exact same mesh and foreshorten it onto the floor plane.
    const perspective = .55;
    canvas.translate(0, surface + perspective * silhouette.bottom);
    canvas.scale(1, -perspective);
    canvas.drawVertices(vertices, BlendMode.srcOver, Paint()..shader = shader);
    canvas.restore();
    // Only the reflected pixels fade; the garment and floor light are outside
    // this layer and retain their original colours.
    canvas.drawRect(
      area,
      Paint()
        ..blendMode = BlendMode.dstIn
        ..shader = ui.Gradient.linear(
          Offset(0, area.top),
          Offset(0, area.bottom),
          [
            Colors.white.withValues(
              alpha: (onGlassStage ? .39 : .44) * glowStrength,
            ),
            Colors.white.withValues(alpha: .15 * glowStrength),
            Colors.transparent,
          ],
          const [0, .53, 1],
        ),
    );
    canvas.restore();
    canvas.restore();
  }

  void _paintFloorLight(Canvas canvas, Rect silhouette) {
    final width = (silhouette.width * 1.12).clamp(28.0, 174.0).toDouble();
    final height = (width * .22).clamp(14.0, 27.0).toDouble();
    // In perspective the light is a flat, soft reflection, not an outlined
    // ring. Its centre sits just below the hem; the sides fade to nothing.
    canvas.save();
    canvas.translate(silhouette.center.dx, silhouette.bottom + height * .21);
    canvas.scale(1, height / width);
    canvas.drawCircle(
      Offset.zero,
      width / 2,
      Paint()
        ..shader = ui.Gradient.radial(
          Offset.zero,
          width / 2,
          [
            glowColor.withValues(alpha: .45 * glowStrength),
            glowColor.withValues(alpha: .15 * glowStrength),
            glowColor.withValues(alpha: 0),
          ],
          const [0, .52, 1],
        ),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant WardrobeWindMeshPainter oldDelegate) {
    return oldDelegate.image != image ||
        oldDelegate.strength != strength ||
        oldDelegate.phase != phase ||
        oldDelegate.glowColor != glowColor ||
        oldDelegate.glowStrength != glowStrength ||
        oldDelegate.glassHemFraction != glassHemFraction ||
        oldDelegate.alphaBounds != alphaBounds ||
        oldDelegate.thumbnail != thumbnail;
  }
}
