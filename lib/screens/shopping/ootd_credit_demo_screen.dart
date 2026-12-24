import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../Services/ootd_credit_demo_service.dart';
import '../../widgets/home/home_luxury_palette.dart';

class OotdCreditDemoScreen extends StatefulWidget {
  const OotdCreditDemoScreen({super.key, this.gateway});
  final OotdCreditDemoGateway? gateway;
  @override
  State<OotdCreditDemoScreen> createState() => _OotdCreditDemoScreenState();
}

class _OotdCreditDemoScreenState extends State<OotdCreditDemoScreen> {
  late final gateway = widget.gateway ?? OotdCreditDemoService();
  CreditDemoSnapshot? snapshot;
  bool busy = true;
  bool requestActive = false;
  String? error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() => _run('GET');

  Future<void> _run(String op, [Map<String, dynamic> args = const {}]) async {
    if (!mounted || requestActive || (op != 'GET' && snapshot == null)) return;
    requestActive = true;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await gateway.call({
        'operation': op,
        if (op != 'GET') 'revision': snapshot!.number('revision'),
        ...args,
      });
      if (mounted) setState(() => snapshot = result);
    } catch (e) {
      if (!mounted) return;
      final message = creditDemoError(e);
      // A transport failure may have happened after the transaction committed.
      // Refresh first; never retry a financial mutation automatically.
      if (op != 'GET') {
        try {
          final current = await gateway.call({'operation': 'GET'});
          if (mounted) setState(() => snapshot = current);
        } catch (_) {}
      }
      if (mounted) setState(() => error = message);
    } finally {
      requestActive = false;
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _changeSupport() async {
    final s = snapshot!;
    String draft = s.text('nextSupportCode') ?? '';
    int fieldVersion = 0;
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, update) => AlertDialog(
          scrollable: true,
          title: const Text('Koho chceš podporiť?'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text('Nový kód platí od nasledujúcej simulovanej platby.'),
              const SizedBox(height: 12),
              TextFormField(
                key: ValueKey('credit-support-input-$fieldVersion'),
                initialValue: draft,
                onChanged: (v) => draft = v,
                textCapitalization: TextCapitalization.characters,
                decoration: const InputDecoration(labelText: 'Referenčný kód'),
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                children: s.supportCodes
                    .map(
                      (code) => ActionChip(
                        label: Text(code),
                        onPressed: () => update(() {
                          draft = code;
                          fieldVersion++;
                        }),
                      ),
                    )
                    .toList(),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, ''),
              child: const Text('Nikoho'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Zrušiť'),
            ),
            FilledButton(
              key: const Key('credit-save-code'),
              onPressed: () => Navigator.pop(ctx, draft),
              child: const Text('Uložiť'),
            ),
          ],
        ),
      ),
    );
    if (result != null && mounted) {
      await _run('SET_SUPPORT', {'code': result.trim()});
    }
  }

  Future<void> _redeem(Map<String, dynamic> store) async {
    final s = snapshot!;
    final min = (store['minimumMinor'] as num).toInt();
    final fixed = (store['fixedMinor'] as num?)?.toInt();
    final available = s.number('availableMinor');
    if (available < min) return;
    String draft = ((fixed ?? min) ~/ 100).toString();
    final amount = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: Text(store['name'].toString()),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'Toto je simulácia. Nevznikne skutočná poukážka ani platba.',
            ),
            const SizedBox(height: 12),
            Text('Dostupné: ${creditEuro(available)}'),
            if (fixed == null)
              TextFormField(
                key: const Key('credit-voucher-amount'),
                initialValue: draft,
                keyboardType: TextInputType.number,
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(5),
                ],
                decoration: const InputDecoration(labelText: 'Hodnota v €'),
                onChanged: (v) => draft = v,
              )
            else
              Text('Poukážka: ${creditEuro(fixed)}'),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Zrušiť'),
          ),
          FilledButton(
            key: const Key('credit-confirm-redeem'),
            onPressed: () {
              final euros = int.tryParse(draft);
              final minor = fixed ?? (euros == null ? 0 : euros * 100);
              if (minor < min || minor > available) {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('Zvoľ hodnotu v dostupnom limite.'),
                  ),
                );
                return;
              }
              Navigator.pop(ctx, minor);
            },
            child: const Text('Vytvoriť testovaciu poukážku'),
          ),
        ],
      ),
    );
    if (amount != null && mounted)
      await _run('REDEEM', {'storeId': store['id'], 'amountMinor': amount});
  }

  Future<void> _reset() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Resetovať simuláciu?'),
        content: const Text(
          'Vymažú sa iba testovacie kredity a história. Tvoj demo kód zostane.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Zrušiť'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Resetovať'),
          ),
        ],
      ),
    );
    if (confirmed == true && mounted) await _run('RESET');
  }

  Widget _card(AppSurfacePalette p, Widget child) => Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      color: p.surface,
      border: Border.all(color: p.border),
      borderRadius: BorderRadius.circular(20),
    ),
    child: child,
  );

  String _paymentCount(Object? count) {
    final n = (count as num?)?.toInt() ?? 0;
    return '$n ${n == 1
        ? 'platba'
        : n >= 2 && n <= 4
        ? 'platby'
        : 'platieb'}';
  }

  Widget _section(AppSurfacePalette p, String title) => Padding(
    padding: const EdgeInsets.only(top: 22, bottom: 10),
    child: Text(title, style: p.titleMedium),
  );

  @override
  Widget build(BuildContext context) {
    final p = AppSurfacePalette.of(context), s = snapshot;
    final muted = TextStyle(color: p.textSecondary, fontSize: 13, height: 1.35);
    return Scaffold(
      backgroundColor: p.bgBottom,
      appBar: AppBar(
        backgroundColor: p.bgTop,
        foregroundColor: p.textPrimary,
        title: Text('OOTD kredity', style: p.titleLarge),
        actions: [
          IconButton(
            tooltip: 'Obnoviť',
            onPressed: busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.fromLTRB(
            18,
            12,
            18,
            24 + MediaQuery.viewPaddingOf(context).bottom,
          ),
          children: [
            _card(
              p,
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.science_outlined, color: p.accent),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      'TESTOVACÍ REŽIM\nKredity nemajú peňažnú hodnotu. Cenu predplatného ani odmeny sme zatiaľ neurčili.',
                      style: muted,
                    ),
                  ),
                ],
              ),
            ),
            if (busy)
              const Padding(
                padding: EdgeInsets.only(top: 8),
                child: LinearProgressIndicator(),
              ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(error!, style: TextStyle(color: p.textPrimary)),
              ),
            if (s == null && !busy)
              TextButton(onPressed: _load, child: const Text('Skúsiť znova')),
            if (s != null) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(20),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(22),
                  gradient: LinearGradient(
                    colors: [p.surfaceElevated, p.surface],
                  ),
                  border: Border.all(color: p.accent.withValues(alpha: .55)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          Icons.account_balance_wallet_outlined,
                          color: p.accent,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            'DOSTUPNÝ TESTOVACÍ KREDIT',
                            style: TextStyle(
                              color: p.accent,
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Text(
                      creditEuro(s.number('availableMinor')),
                      key: const Key('credit-balance'),
                      style: TextStyle(
                        color: p.textPrimary,
                        fontSize: 40,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Flexible(
                          child: Text('Čaká na potvrdenie', style: muted),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          creditEuro(s.number('pendingMinor')),
                          key: const Key('credit-pending'),
                          style: TextStyle(
                            color: p.accent,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                    if (s.number('debtMinor') > 0)
                      Text(
                        'Nevyrovnané refundácie: ${creditEuro(s.number('debtMinor'))}',
                        style: muted,
                      ),
                    const SizedBox(height: 8),
                    Text('Použiť môžeš len potvrdené kredity.', style: muted),
                  ],
                ),
              ),
              _section(p, 'Pozvi priateľov'),
              _card(
                p,
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Tvoj testovací referenčný kód', style: muted),
                    const SizedBox(height: 6),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            s.text('ownCode') ?? '',
                            style: p.titleMedium,
                          ),
                        ),
                        IconButton(
                          tooltip: 'Kopírovať testovací kód',
                          icon: const Icon(Icons.copy_rounded),
                          onPressed: () async {
                            await Clipboard.setData(
                              ClipboardData(text: s.text('ownCode') ?? ''),
                            );
                            if (mounted)
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content: Text('Testovací kód skopírovaný.'),
                                ),
                              );
                          },
                        ),
                      ],
                    ),
                    Text(
                      'V simulácii získavaš ${creditEuro(s.number('rewardMinor'))} za každú úspešnú mesačnú platbu priamo pozvaného človeka. Bez ďalších úrovní.',
                      style: muted,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              _card(
                p,
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Koho podporuješ', style: p.titleMedium),
                    const SizedBox(height: 6),
                    Text(
                      'Pri poslednej platbe: ${s.text('supportLastCycle') ?? 'nikoho'}',
                      style: muted,
                    ),
                    Text(
                      'Od ďalšej platby: ${s.text('nextSupportCode') ?? 'nikoho'}',
                      style: muted,
                    ),
                    if (s.data['supportPaidMinor'] is Map)
                      for (final entry
                          in (s.data['supportPaidMinor'] as Map).entries)
                        if (entry.value is num && (entry.value as num) > 0)
                          Text(
                            'Testovacia odmena pre ${entry.key}: ${creditEuro((entry.value as num).toInt())}',
                            style: muted,
                          ),
                    const SizedBox(height: 8),
                    OutlinedButton(
                      key: const Key('credit-change-code'),
                      onPressed: busy ? null : _changeSupport,
                      child: const Text('Zmeniť referenčný kód'),
                    ),
                  ],
                ),
              ),
              _section(p, 'Použiť kredity'),
              Text(
                'Ukážka dvoch spôsobov uplatnenia. Skutoční partneri zatiaľ nie sú pripojení.',
                style: muted,
              ),
              const SizedBox(height: 8),
              for (final store in s.rows('stores')) ...[
                _card(
                  p,
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Icon(Icons.storefront_outlined, color: p.accent),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              store['name'].toString(),
                              style: p.titleMedium,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(
                        store['fixedMinor'] == null
                            ? 'Ľubovoľná celá suma od ${creditEuro((store['minimumMinor'] as num).toInt())}'
                            : 'Pevná hodnota ${creditEuro((store['fixedMinor'] as num).toInt())}',
                        style: muted,
                      ),
                      if (s.number('availableMinor') <
                          (store['minimumMinor'] as num).toInt())
                        Text(
                          'Chýba ti ešte ${creditEuro((store['minimumMinor'] as num).toInt() - s.number('availableMinor'))}.',
                          style: muted,
                        ),
                      const SizedBox(height: 8),
                      OutlinedButton(
                        key: ValueKey('credit-store-${store['id']}'),
                        onPressed:
                            busy ||
                                s.number('availableMinor') <
                                    (store['minimumMinor'] as num).toInt()
                            ? null
                            : () => _redeem(store),
                        child: const Text('Vytvoriť poukážku'),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 8),
              ],
              _section(p, 'História'),
              if (s.rows('history').isEmpty)
                Text(
                  'Zatiaľ nemáš žiadne testovacie transakcie.',
                  style: muted,
                ),
              for (final row in s.rows('history'))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(
                    row['type'] == 'redeem'
                        ? Icons.card_giftcard
                        : row['type'] == 'refund'
                        ? Icons.undo
                        : Icons.savings_outlined,
                    color: p.accent,
                  ),
                  title: Text(
                    switch (row['type']) {
                      'pending' => 'Čaká na potvrdenie',
                      'earned' => 'Pripísané odmeny',
                      'refund' => 'Vrátená testovacia platba',
                      _ => 'Testovacia poukážka ${row['voucherRef']}',
                    },
                    style: TextStyle(
                      color: p.textPrimary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  subtitle: Text(
                    'Testovací mesiac ${row['cycle']}${row['count'] != null ? ' • ${_paymentCount(row['count'])}' : ''}',
                    style: muted,
                  ),
                  trailing: Text(
                    creditEuro((row['amountMinor'] as num).toInt()),
                    style: TextStyle(color: p.textPrimary),
                  ),
                ),
              _section(p, 'Simulátor • iba pre testovanie'),
              _card(
                p,
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Simulovaný počet priamo pozvaných platiacich používateľov:',
                      style: muted,
                    ),
                    Wrap(
                      spacing: 7,
                      children: [0, 2, 10, 50]
                          .map(
                            (n) => ChoiceChip(
                              key: ValueKey('credit-count-$n'),
                              label: Text('$n'),
                              selected:
                                  s.number('simulatedSubscriberCount') == n,
                              onSelected: busy
                                  ? null
                                  : (_) => _run('SET_COUNT', {'count': n}),
                            ),
                          )
                          .toList(),
                    ),
                    Text(
                      'Dokončených testovacích mesiacov: ${s.number('cycle')}',
                      style: muted,
                    ),
                    const SizedBox(height: 8),
                    FilledButton(
                      key: const Key('credit-renew'),
                      onPressed: busy || !s.flag('canRenew')
                          ? null
                          : () => _run('RENEW'),
                      child: const Text('Simulovať mesačné platby'),
                    ),
                    OutlinedButton(
                      key: const Key('credit-settle'),
                      onPressed: busy || !s.flag('canSettle')
                          ? null
                          : () => _run('SETTLE'),
                      child: const Text('Potvrdiť testovacie odmeny'),
                    ),
                    OutlinedButton(
                      key: const Key('credit-refund'),
                      onPressed: busy || !s.flag('canRefund')
                          ? null
                          : () => _run('REFUND'),
                      child: const Text('Simulovať vrátenie jednej platby'),
                    ),
                    TextButton(
                      onPressed: busy ? null : _reset,
                      child: const Text('Resetovať simuláciu'),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
