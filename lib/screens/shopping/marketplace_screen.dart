import 'dart:async';
import 'wishlist_web_screen.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../widgets/partner_product_thumbnail.dart';
import '../../widgets/wishlist_web_heart.dart';
import '../../models/partner_web_results.dart';
import 'package:flutter/material.dart';
import '../../Services/marketplace_service.dart';
import '../../Services/wishlist_web_service.dart';
import '../../widgets/home/home_luxury_palette.dart';
import '../../widgets/marketplace_garment_art.dart';

class MarketplaceScreen extends StatefulWidget {
  const MarketplaceScreen({
    super.key,
    this.gateway,
    this.favorites,
    this.wishlistBuilder,
  });
  final MarketplaceGateway? gateway;
  final MarketplaceFavorites? favorites;
  final WidgetBuilder? wishlistBuilder;
  @override
  State<MarketplaceScreen> createState() => _MarketplaceScreenState();
}

class _MarketplaceScreenState extends State<MarketplaceScreen> {
  MarketplaceGateway get gateway =>
      widget.gateway ?? MarketplaceFavorites.instance.gateway;
  MarketplaceFavorites get favorites =>
      widget.favorites ?? MarketplaceFavorites.instance;
  final search = TextEditingController();
  Map<String, dynamic> filters = {};
  Map<String, dynamic> options = {};
  List<MarketProduct> products = [];
  int? total, nextOffset;
  bool publicPreview = false;
  int? checkedAt;
  int sizeUnknownCount = 0;
  String cursor = '';
  bool loading = true;
  Object? error;
  int revision = 0;
  Timer? debounce;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) load();
    });
  }

  @override
  void dispose() {
    revision++;
    debounce?.cancel();
    search.dispose();
    super.dispose();
  }

  Future<void> load({bool more = false}) async {
    if (more && (loading || nextOffset == null)) return;
    final token = ++revision,
        owner = favorites.sessionKey(),
        favRev = favorites.revision;
    setState(() {
      loading = true;
      error = null;
      if (!more) {
        products = [];
        total = null;
        nextOffset = null;
      }
    });
    try {
      final page = await gateway.search({
        ...filters,
        'search': search.text.trim(),
        if (more) 'offset': nextOffset,
        if (more) 'cursor': cursor,
      });
      if (!mounted || token != revision || owner != favorites.sessionKey())
        return;
      if (!page.publicPreview)
        favorites.observePage(page.savedIds, owner, favRev);
      setState(() {
        products = [if (more) ...products, ...page.items];
        options = page.options;
        publicPreview = page.publicPreview;
        checkedAt = page.checkedAt;
        sizeUnknownCount = page.sizeUnknownCount;
        total = page.total;
        nextOffset = page.nextOffset;
        cursor = page.cursor;
      });
    } catch (e) {
      if (mounted && token == revision && owner == favorites.sessionKey())
        setState(() => error = e);
    } finally {
      if (mounted && token == revision) {
        setState(() => loading = false);
      }
    }
  }

  void setFilter(String key, dynamic value) {
    setState(() {
      filters = {...filters};
      if (value == null) {
        filters.remove(key);
      } else {
        filters[key] = value;
      }
      if (key == 'size' && value == null) filters.remove('includeUnknown');
      if (key == 'category') {
        final sizes = _sizesFor(options, value);
        if (filters['size'] != null && !sizes.contains(filters['size']))
          filters.remove('size');
      }
    });
    debounce?.cancel();
    unawaited(load());
  }

  Future<void> editFilters() async {
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _MarketFilters(
        options: options,
        initial: filters,
        publicPreview: publicPreview,
      ),
    );
    if (result == null || !mounted) return;
    setState(() => filters = result);
    unawaited(load());
  }

  List<Map<String, dynamic>> choices(String key) => _choices(options, key);
  String label(String key, String id) =>
      choices(
        key,
      ).where((e) => e['id'] == id).firstOrNull?['label']?.toString() ??
      id;
  int get activeFilters => filters.keys
      .where((k) => k != 'category' && k != 'sort' && k != 'includeUnknown')
      .length;
  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context);
    return Scaffold(
      backgroundColor: p.bgBottom,
      appBar: AppBar(
        backgroundColor: p.bgTop,
        foregroundColor: p.textPrimary,
        title: Text('Marketplace', style: p.titleLarge),
        actions: [
          IconButton(
            key: const Key('market-filters'),
            tooltip: 'Filtre',
            onPressed: options.isEmpty ? null : editFilters,
            icon: Badge(
              isLabelVisible: activeFilters > 0,
              label: Text('$activeFilters'),
              child: const Icon(Icons.tune_rounded),
            ),
          ),
          IconButton(
            key: const Key('market-wishlist'),
            tooltip: 'Wishlist',
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(
                builder:
                    widget.wishlistBuilder ?? (_) => const WishlistWebScreen(),
              ),
            ),
            icon: Icon(Icons.favorite_rounded, color: p.accent, size: 27),
          ),
        ],
      ),
      body: DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [p.bgTop, p.bgMid, p.bgBottom],
          ),
        ),
        child: RefreshIndicator(
          onRefresh: load,
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(18, 6, 18, 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Všetky obchody. Jeden šatník.',
                        style: p.titleMedium,
                      ),
                      const SizedBox(height: 6),
                      Text(
                        publicPreview
                            ? 'Skúšobný výber reálnych produktov · ceny pri kontrole ' +
                                  _dateLabel(checkedAt)
                            : 'Ukážkový katalóg · ceny, obrázky a skladové zásoby sú simulované.',
                        style: TextStyle(color: p.textSecondary, fontSize: 12),
                      ),
                      if (publicPreview)
                        Text(
                          '? neoverené · preškrtnuté: nedostupné',
                          style: TextStyle(
                            color: p.textSecondary,
                            fontSize: 10,
                          ),
                        ),
                      const SizedBox(height: 14),
                      TextField(
                        key: const Key('market-search'),
                        controller: search,
                        textInputAction: TextInputAction.search,
                        maxLength: 100,
                        style: TextStyle(color: p.textPrimary),
                        decoration: InputDecoration(
                          counterText: '',
                          hintText: 'Nájdi svoje obľúbené kúsky',
                          prefixIcon: const Icon(Icons.search_rounded),
                          suffixIcon: search.text.isEmpty
                              ? null
                              : IconButton(
                                  onPressed: () {
                                    search.clear();
                                    debounce?.cancel();
                                    unawaited(load());
                                  },
                                  icon: const Icon(Icons.close),
                                ),
                          filled: true,
                          fillColor: p.surfaceElevated,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(16),
                            borderSide: BorderSide.none,
                          ),
                        ),
                        onChanged: (_) {
                          setState(() {});
                          debounce?.cancel();
                          revision++;
                          debounce = Timer(
                            const Duration(milliseconds: 350),
                            load,
                          );
                        },
                        onSubmitted: (_) {
                          debounce?.cancel();
                          unawaited(load());
                        },
                      ),
                      const SizedBox(height: 12),
                      if (options.isNotEmpty)
                        Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          children: [
                            ChoiceChip(
                              visualDensity: VisualDensity.compact,
                              materialTapTargetSize:
                                  MaterialTapTargetSize.shrinkWrap,
                              labelPadding: const EdgeInsets.symmetric(
                                horizontal: 2,
                              ),
                              label: const Text('Všetko'),
                              selected: filters['category'] == null,
                              onSelected: (_) => setFilter('category', null),
                            ),
                            for (final option in choices('categories'))
                              ChoiceChip(
                                visualDensity: VisualDensity.compact,
                                materialTapTargetSize:
                                    MaterialTapTargetSize.shrinkWrap,
                                labelPadding: const EdgeInsets.symmetric(
                                  horizontal: 2,
                                ),
                                key: ValueKey(
                                  'market-category-' + option['id'].toString(),
                                ),
                                label: Text(option['label'].toString()),
                                selected: filters['category'] == option['id'],
                                onSelected: (_) =>
                                    setFilter('category', option['id']),
                              ),
                          ],
                        ),
                      if (activeFilters > 0)
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Wrap(
                            spacing: 6,
                            children: [
                              if (filters['size'] != null)
                                InputChip(
                                  label: Text(
                                    'Veľkosť ' + filters['size'].toString(),
                                  ),
                                  onDeleted: () => setFilter('size', null),
                                ),
                              if (filters['size'] != null &&
                                  filters['includeUnknown'] == true)
                                InputChip(
                                  label: const Text('Aj neoverené'),
                                  onDeleted: () =>
                                      setFilter('includeUnknown', null),
                                ),
                              if (filters['color'] != null)
                                InputChip(
                                  label: Text(
                                    label('colors', filters['color']),
                                  ),
                                  onDeleted: () => setFilter('color', null),
                                ),
                              if (filters['audience'] != null)
                                InputChip(
                                  label: Text(
                                    label('audiences', filters['audience']),
                                  ),
                                  onDeleted: () => setFilter('audience', null),
                                ),
                              if (filters['store'] != null)
                                InputChip(
                                  label: Text(
                                    label('stores', filters['store']),
                                  ),
                                  onDeleted: () => setFilter('store', null),
                                ),
                              if (filters['maxPriceMinor'] != null)
                                InputChip(
                                  label: Text(
                                    'Do ' +
                                        wishlistEuro(filters['maxPriceMinor']),
                                  ),
                                  onDeleted: () =>
                                      setFilter('maxPriceMinor', null),
                                ),
                            ],
                          ),
                        ),
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              total != null
                                  ? _countLabel(total!)
                                  : loading
                                  ? 'Načítavam katalóg…'
                                  : _countLabel(products.length),
                              key: const Key('market-count'),
                              style: TextStyle(
                                color: p.textSecondary,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          if (options.isNotEmpty)
                            DropdownButton<String>(
                              key: const Key('market-sort'),
                              value: filters['sort'] ?? 'recommended',
                              dropdownColor: p.surfaceElevated,
                              style: TextStyle(
                                color: p.textPrimary,
                                fontSize: 12,
                              ),
                              underline: const SizedBox(),
                              items: const [
                                DropdownMenuItem(
                                  value: 'recommended',
                                  child: Text('Podľa názvu'),
                                ),
                                DropdownMenuItem(
                                  value: 'price_asc',
                                  child: Text('Od najlacnejších'),
                                ),
                                DropdownMenuItem(
                                  value: 'price_desc',
                                  child: Text('Od najdrahších'),
                                ),
                              ],
                              onChanged: (v) => setFilter('sort', v),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              if (loading && products.isEmpty)
                const SliverToBoxAdapter(
                  child: Center(
                    child: Padding(
                      padding: EdgeInsets.all(32),
                      child: CircularProgressIndicator(),
                    ),
                  ),
                ),
              if (error != null)
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      children: [
                        Text(
                          'Katalóg sa nepodarilo načítať. Skús to znova.',
                          style: TextStyle(color: p.textPrimary),
                        ),
                        TextButton(
                          onPressed: () => load(),
                          child: const Text('Skúsiť znova'),
                        ),
                      ],
                    ),
                  ),
                ),
              if (publicPreview &&
                  !loading &&
                  filters['size'] != null &&
                  sizeUnknownCount > 0 &&
                  filters['includeUnknown'] != true)
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 18,
                      vertical: 6,
                    ),
                    child: TextButton.icon(
                      key: const Key('market-include-unknown'),
                      onPressed: () => setFilter('includeUnknown', true),
                      icon: const Icon(Icons.help_outline),
                      label: Text(
                        'Zobraziť aj ' +
                            _countLabel(sizeUnknownCount) +
                            ' s neoverenou veľkosťou',
                      ),
                    ),
                  ),
                ),
              if (!loading && error == null && products.isEmpty)
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.all(28),
                    child: Column(
                      children: [
                        Icon(
                          Icons.search_off,
                          size: 45,
                          color: p.textSecondary,
                        ),
                        const SizedBox(height: 12),
                        Text(
                          'Žiadne produkty pre tieto filtre',
                          style: p.titleMedium,
                        ),
                        TextButton(
                          onPressed: () {
                            search.clear();
                            setState(() => filters = {});
                            unawaited(load());
                          },
                          child: const Text('Zrušiť filtre'),
                        ),
                      ],
                    ),
                  ),
                ),
              SliverPadding(
                padding: const EdgeInsets.symmetric(horizontal: 18),
                sliver: SliverGrid(
                  gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 2,
                    crossAxisSpacing: 10,
                    mainAxisSpacing: 12,
                    mainAxisExtent: marketCardHeight(
                      context,
                      products,
                      selectedSize: filters['size'] as String?,
                    ),
                  ),
                  delegate: SliverChildBuilderDelegate(
                    (context, i) => MarketProductCard(
                      key: ValueKey('market-product-' + products[i].id),
                      product: products[i],
                      favorites: favorites,
                      selectedSize: filters['size'] as String?,
                    ),
                    childCount: products.length,
                  ),
                ),
              ),
              if (nextOffset != null)
                SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.all(18),
                    child: OutlinedButton(
                      onPressed: loading ? null : () => load(more: true),
                      child: Text(loading ? 'Načítavam…' : 'Načítať ďalšie'),
                    ),
                  ),
                ),
              const SliverToBoxAdapter(child: SizedBox(height: 20)),
            ],
          ),
        ),
      ),
    );
  }
}

String _dateLabel(int? timestamp) {
  if (timestamp == null) return 'neznáma';
  final d = DateTime.fromMillisecondsSinceEpoch(timestamp).toLocal();
  return '${d.day}. ${d.month}. ${d.hour}:${d.minute.toString().padLeft(2, '0')}';
}

class _MarketImage extends StatelessWidget {
  const _MarketImage({required this.product});
  final MarketProduct product;
  @override
  Widget build(BuildContext context) {
    final source = product.publicProduct;
    if (source == null) return MarketGarmentArt(product: product);
    return PartnerProductThumbnail(
      store: source.store,
      imageUrl: source.imageUrl,
      width: double.infinity,
      height: double.infinity,
      decodeWidth: 550,
      decodeHeight: null,
    );
  }
}

String _countLabel(int count) =>
    '$count ${count == 1
        ? 'produkt'
        : count >= 2 && count <= 4
        ? 'produkty'
        : 'produktov'}';

List<String> _sizesFor(Map<String, dynamic> options, Object? category) {
  final byType = options['sizesByCategory'];
  final raw = category != null && byType is Map
      ? byType[category] ?? options['sizes']
      : options['sizes'];
  return raw is List ? raw.whereType<String>().toList() : [];
}

List<Map<String, dynamic>> _choices(Map<String, dynamic> options, String key) {
  final raw = options[key];
  return raw is List
      ? raw.whereType<Map>().map((v) => Map<String, dynamic>.from(v)).toList()
      : [];
}

class _MarketFilters extends StatefulWidget {
  const _MarketFilters({
    required this.options,
    required this.initial,
    required this.publicPreview,
  });
  final Map<String, dynamic> options, initial;
  final bool publicPreview;
  @override
  State<_MarketFilters> createState() => _MarketFiltersState();
}

class _MarketFiltersState extends State<_MarketFilters> {
  late Map<String, dynamic> values = {...widget.initial};
  late final price = TextEditingController(
    text: values['maxPriceMinor'] == null
        ? ''
        : (values['maxPriceMinor'] / 100).toString(),
  );
  String? priceError;
  int resetVersion = 0;
  @override
  void dispose() {
    price.dispose();
    super.dispose();
  }

  Widget dropdown(
    String key,
    String title,
    List<Map<String, dynamic>> choices,
  ) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: DropdownButtonFormField<String>(
        key: resetVersion == 0
            ? ValueKey('market-filter-' + key)
            : ValueKey('market-filter-' + key + resetVersion.toString()),
        value: values[key] as String?,
        decoration: InputDecoration(
          labelText: title,
          border: const OutlineInputBorder(),
        ),
        isExpanded: true,
        items: [
          const DropdownMenuItem<String>(value: null, child: Text('Všetky')),
          ...choices.map(
            (e) => DropdownMenuItem(
              value: e['id'].toString(),
              child: Text(e['label'].toString()),
            ),
          ),
        ],
        onChanged: (v) => setState(() {
          if (v == null) {
            values.remove(key);
          } else {
            values[key] = v;
          }
          if (key == 'category' &&
              values['size'] != null &&
              !_sizesFor(widget.options, v).contains(values['size'])) {
            values.remove('size');
            resetVersion++;
          }
        }),
      ),
    );
  }

  void apply() {
    final raw = price.text.trim().replaceAll(',', '.');
    if (raw.isEmpty) {
      values.remove('maxPriceMinor');
    } else {
      final number = double.tryParse(raw);
      if (number == null ||
          !number.isFinite ||
          number < 0.01 ||
          number > 10000) {
        setState(() => priceError = 'Zadaj platnú cenu do 10 000 €');
        return;
      }
      values['maxPriceMinor'] = (number * 100).round();
    }
    Navigator.pop(context, values);
  }

  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context),
        rawSizes = _sizesFor(widget.options, values['category']);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(child: Text('Filtre', style: p.titleLarge)),
                  TextButton(
                    onPressed: () {
                      setState(() {
                        values = {};
                        resetVersion++;
                        priceError = null;
                      });
                      price.clear();
                    },
                    child: const Text('Vymazať'),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              dropdown(
                'category',
                'Kategória',
                _choices(widget.options, 'categories'),
              ),
              dropdown(
                'audience',
                'Pre koho',
                _choices(widget.options, 'audiences'),
              ),
              dropdown(
                'size',
                'Veľkosť',
                rawSizes.map((s) => {'id': s, 'label': s}).toList(),
              ),
              if (widget.publicPreview && values['size'] != null)
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Zahrnúť aj neoverené veľkosti'),
                  subtitle: const Text('Nejde o potvrdený sklad.'),
                  value: values['includeUnknown'] == true,
                  onChanged: (v) => setState(() {
                    values['includeUnknown'] = v;
                  }),
                ),
              dropdown('color', 'Farba', _choices(widget.options, 'colors')),
              dropdown('store', 'Obchod', _choices(widget.options, 'stores')),
              TextField(
                key: const Key('market-price-limit'),
                controller: price,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: 'Maximálna cena (€)',
                  errorText: priceError,
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const Key('market-apply-filters'),
                  onPressed: apply,
                  child: const Text('Zobraziť produkty'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Direct product URL for the private pilot. A future approved affiliate
/// integration must supply its server-validated outbound link; never append
/// invented tracking parameters to public merchant URLs.
Future<bool> openMarketplaceProduct(
  MarketProduct product, {
  Future<bool> Function(Uri)? openLink,
}) async {
  final source = product.publicProduct;
  if (source == null) return false;
  final uri = PartnerWebLinkPolicy.productUri(source.store, source.url);
  if (uri == null) return false;
  try {
    return await (openLink ??
        (uri) => launchUrl(uri, mode: LaunchMode.externalApplication))(uri);
  } catch (_) {
    return false;
  }
}

const _sizeFont = 11.0;
const _sizeSpacing = 7.0;
String _sizeText(String key, String status) =>
    status == 'UNKNOWN' ? '$key?' : key;
List<MapEntry<String, String>> _visibleSizes(
  MarketProduct product,
  String? selected,
) {
  final sizes = Map<String, String>.of(product.sizes);
  // A requested size with no evidence is identified as unknown, not as an
  // offered or available size. The prompt above the price retains that fact.
  if (selected != null && sizes.isEmpty) return [];
  return sizes.entries.toList();
}

double marketCardHeight(
  BuildContext context,
  List<MarketProduct> products, {
  String? selectedSize,
}) {
  final width = (MediaQuery.sizeOf(context).width - 46) / 2 - 20;
  final fontScale = MediaQuery.textScalerOf(context);
  var maxLines = 1;
  for (final product in products) {
    var lines = 1, row = 0.0;
    for (final size in _visibleSizes(product, selectedSize)) {
      final painter = TextPainter(
        text: TextSpan(
          text: _sizeText(size.key, size.value),
          style: const TextStyle(
            fontSize: _sizeFont,
            fontWeight: FontWeight.w700,
          ),
        ),
        textScaler: fontScale,
        textDirection: TextDirection.ltr,
      )..layout();
      final itemWidth = painter.width + _sizeSpacing;
      if (row > 0 && row + itemWidth > width) {
        lines++;
        row = 0;
      }
      row += itemWidth;
      painter.dispose();
    }
    if (lines > maxLines) maxLines = lines;
  }
  return 245 + maxLines * (fontScale.scale(_sizeFont) * 1.3 + 4) + 10;
}

/// Display all source-reported sizes, no generated size list, and emphasize
/// the selected size only when that size is actually verified as available.
class MarketSizeStrip extends StatelessWidget {
  const MarketSizeStrip({super.key, required this.product, this.selectedSize});
  final MarketProduct product;
  final String? selectedSize;
  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context),
        entries = _visibleSizes(product, selectedSize);
    if (entries.isEmpty)
      return Text(
        selectedSize != null
            ? 'Veľkosť $selectedSize neoverená'
            : 'Veľkosti neoverené',
        style: TextStyle(color: p.textSecondary, fontSize: _sizeFont),
      );
    return Wrap(
      spacing: _sizeSpacing,
      runSpacing: 3,
      children: [
        for (final entry in entries)
          Semantics(
            label:
                entry.key +
                (entry.value == 'AVAILABLE'
                    ? ' skladom'
                    : entry.value == 'UNAVAILABLE'
                    ? ' nedostupná'
                    : ' neoverená'),
            excludeSemantics: true,
            child: Text(
              _sizeText(entry.key, entry.value),
              key: ValueKey('market-size-' + entry.key),
              style: TextStyle(
                color: entry.value == 'AVAILABLE' && selectedSize == entry.key
                    ? p.textPrimary
                    : entry.value == 'UNAVAILABLE'
                    ? p.textSecondary.withValues(alpha: .55)
                    : p.textSecondary,
                fontWeight:
                    entry.value == 'AVAILABLE' && selectedSize == entry.key
                    ? FontWeight.w800
                    : FontWeight.w500,
                decoration: entry.value == 'UNAVAILABLE'
                    ? TextDecoration.lineThrough
                    : null,
                fontSize: _sizeFont,
              ),
            ),
          ),
      ],
    );
  }
}

class MarketProductCard extends StatelessWidget {
  const MarketProductCard({
    super.key,
    required this.product,
    required this.favorites,
    this.selectedSize,
    this.openLink,
  });
  final MarketProduct product;
  final MarketplaceFavorites favorites;
  final String? selectedSize;
  final Future<bool> Function(Uri)? openLink;
  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context);
    return Material(
      color: p.surfaceElevated,
      borderRadius: BorderRadius.circular(15),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () async {
          if (!product.isPublic) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(
                content: Text('Ukážkový produkt nemá skutočný odkaz.'),
              ),
            );
            return;
          }
          final opened = await openMarketplaceProduct(
            product,
            openLink: openLink,
          );
          if (!opened && context.mounted)
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Obchod sa nepodarilo otvoriť.')),
            );
        },
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  _MarketImage(product: product),
                  Positioned(
                    right: 4,
                    top: 4,
                    child: MarketHeart(product: product, favorites: favorites),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 9, 10, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    product.brand == product.store
                        ? product.store
                        : [product.brand, product.store].join(' · '),
                    style: TextStyle(color: p.textSecondary, fontSize: 11),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    product.name,
                    style: TextStyle(
                      color: p.textPrimary,
                      fontWeight: FontWeight.w600,
                      fontSize: 14,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    product.colorLabel,
                    style: TextStyle(color: p.textSecondary, fontSize: 11),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: 5),
                  MarketSizeStrip(product: product, selectedSize: selectedSize),
                  const SizedBox(height: 5),
                  Text(
                    wishlistEuro(product.priceMinor),
                    style: TextStyle(
                      color: p.accent,
                      fontSize: 17,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class MarketHeart extends StatelessWidget {
  const MarketHeart({
    super.key,
    required this.product,
    required this.favorites,
  });
  final MarketProduct product;
  final MarketplaceFavorites favorites;
  @override
  Widget build(BuildContext context) {
    if (product.publicProduct != null)
      return Material(
        color: AppSurfacePalette.of(
          context,
        ).surfaceElevated.withValues(alpha: .92),
        shape: const CircleBorder(),
        child: WishlistWebHeart(product: product.publicProduct!),
      );
    return ListenableBuilder(
      listenable: favorites,
      builder: (context, _) {
        final p = AppSurfacePalette.of(context),
            saved = favorites.contains(product.id);
        return Material(
          color: p.surfaceElevated.withValues(alpha: .92),
          shape: const CircleBorder(),
          child: IconButton(
            key: ValueKey('market-heart-' + product.id),
            tooltip: saved ? 'Odstrániť z wishlistu' : 'Pridať do wishlistu',
            icon: Icon(
              saved ? Icons.favorite_rounded : Icons.favorite_border_rounded,
              color: saved ? const Color(0xFFE45E66) : p.textPrimary,
            ),
            onPressed: favorites.busy(product.id)
                ? null
                : () async {
                    try {
                      await favorites.toggle(product);
                    } catch (_) {
                      if (context.mounted)
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(
                            content: Text('Wishlist sa nepodarilo upraviť.'),
                          ),
                        );
                    }
                  },
          ),
        );
      },
    );
  }
}

Future<void> showMarketDetail(
  BuildContext context,
  MarketProduct item,
  MarketplaceFavorites favorites,
) => showModalBottomSheet<void>(
  context: context,
  isScrollControlled: true,
  builder: (context) {
    final p = AppSurfacePalette.of(context);
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(height: 200, child: _MarketImage(product: item)),
            Row(
              children: [
                Expanded(child: Text(item.name, style: p.titleLarge)),
                MarketHeart(product: item, favorites: favorites),
              ],
            ),
            Text(
              [
                item.brand,
                item.store,
                item.colorLabel,
              ].where((s) => s.isNotEmpty).join(' · '),
              style: TextStyle(color: p.textSecondary),
            ),
            const SizedBox(height: 8),
            Text(wishlistEuro(item.priceMinor), style: p.titleLarge),
            const SizedBox(height: 16),
            Text(
              item.isPublic
                  ? 'Dostupnosť veľkostí'
                  : 'Veľkosti v ukážkovom obchode',
              style: p.titleMedium,
            ),
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 5,
              children: [
                for (final e in item.sizes.entries)
                  Chip(
                    avatar: Icon(
                      e.value == 'AVAILABLE'
                          ? Icons.check
                          : e.value == 'UNAVAILABLE'
                          ? Icons.close
                          : Icons.help_outline,
                      size: 16,
                      color: e.value == 'AVAILABLE'
                          ? Colors.green
                          : e.value == 'UNAVAILABLE'
                          ? Colors.redAccent
                          : p.textSecondary,
                    ),
                    label: Text(e.key),
                  ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              item.isPublic && item.sizes.isEmpty
                  ? 'Obchod neposkytol overené zásoby jednotlivých veľkostí.'
                  : '✓ Skladom   × Nedostupné   ? Neoverené',
              style: TextStyle(color: p.textSecondary),
            ),
            const SizedBox(height: 16),
            Text(
              item.isPublic
                  ? 'Cena pri kontrole ' +
                        _dateLabel(item.checkedAt) +
                        '. Aktuálnu cenu a veľkosti si over v obchode.'
                  : 'Ukážkový produkt. Nákup a upozornenia na skutočnú cenu alebo sklad budú dostupné až po pripojení partnera.',
            ),
            if (item.publicProduct != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: () async {
                      final uri = Uri.tryParse(item.publicProduct!.url);
                      if (uri != null)
                        await launchUrl(
                          uri,
                          mode: LaunchMode.externalApplication,
                        );
                    },
                    icon: const Icon(Icons.open_in_new),
                    label: const Text('Pozrieť v obchode'),
                  ),
                ),
              ),

            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Zavrieť detail'),
              ),
            ),
          ],
        ),
      ),
    );
  },
);

/// A section on the existing Wishlist. Demo entries never poll or notify.
class MarketplaceDemoWishlistSection extends StatefulWidget {
  const MarketplaceDemoWishlistSection({super.key, this.favorites});
  final MarketplaceFavorites? favorites;
  @override
  State<MarketplaceDemoWishlistSection> createState() =>
      _MarketplaceDemoWishlistSectionState();
}

class _MarketplaceDemoWishlistSectionState
    extends State<MarketplaceDemoWishlistSection> {
  MarketplaceFavorites get favorites =>
      widget.favorites ?? MarketplaceFavorites.instance;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(favorites.load());
    });
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: favorites,
    builder: (context, _) {
      final items = favorites.items, p = AppSurfacePalette.of(context);
      if (items.isEmpty) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.only(top: 18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Ukážkové kúsky z Marketplace', style: p.titleMedium),
            const SizedBox(height: 4),
            Text(
              'Testovacie produkty · bez skutočného sledovania ceny a skladu.',
              style: TextStyle(color: p.textSecondary, fontSize: 12),
            ),
            for (final item in items)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Material(
                  color: p.surfaceElevated,
                  borderRadius: BorderRadius.circular(14),
                  child: ListTile(
                    key: ValueKey('market-saved-' + item.id),
                    onTap: () => showMarketDetail(context, item, favorites),
                    leading: SizedBox(
                      width: 64,
                      height: 64,
                      child: _MarketImage(product: item),
                    ),
                    title: Text(item.name),
                    subtitle: Text(
                      item.store + ' · ' + wishlistEuro(item.priceMinor),
                    ),
                    trailing: MarketHeart(product: item, favorites: favorites),
                  ),
                ),
              ),
          ],
        ),
      );
    },
  );
}
