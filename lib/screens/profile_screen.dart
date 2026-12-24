import 'package:outfitofTheDay/widgets/home/home_luxury_palette.dart';

import 'dart:ui';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import '../Services/auth_session.dart';
import '../app/app_appearance.dart';
import 'premium_screen.dart';
import '../Services/ootd_credit_demo_service.dart';
import 'shopping/ootd_credit_demo_screen.dart';
import 'style_preferences_screen.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final FirebaseAuth _auth = FirebaseAuth.instance;
  bool _isSigningOut = false;

  Future<void> _onSignOut() async {
    if (_isSigningOut) return;

    setState(() {
      _isSigningOut = true;
    });

    try {
      await AuthSession.instance.signOut();
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Odhlásenie sa nepodarilo. Skús to prosím znova.'),
        ),
      );
    } finally {
      if (!mounted) return;
      setState(() {
        _isSigningOut = false;
      });
    }
  }

  Future<void> _confirmSignOut() async {
    if (_isSigningOut) return;

    final shouldSignOut = await showDialog<bool>(
      context: context,
      barrierDismissible: true,
      builder: (context) {
        return AlertDialog(
          backgroundColor: AppSurfacePalette.of(context).surface,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(16),
            side: BorderSide(color: AppSurfacePalette.of(context).border),
          ),
          title: Text(
            'Odhlásiť sa?',
            style: TextStyle(
              color: AppSurfacePalette.of(context).textPrimary,
              fontWeight: FontWeight.w700,
            ),
          ),
          content: Text(
            'Naozaj sa chceš odhlásiť z tohto účtu?',
            style: TextStyle(
              color: AppSurfacePalette.of(context).textSecondary,
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(
                'Zrušiť',
                style: TextStyle(
                  color: AppSurfacePalette.of(context).textSecondary,
                ),
              ),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: AppSurfacePalette.of(context).accent,
                foregroundColor: AppSurfacePalette.of(context).onAccent,
              ),
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Odhlásiť sa'),
            ),
          ],
        );
      },
    );

    if (shouldSignOut == true) {
      await _onSignOut();
    }
  }

  void _openSettingsSheet() {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (sheetContext) {
        return SafeArea(
          top: false,
          child: Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
            decoration: BoxDecoration(
              color: AppSurfacePalette.of(context).surface,
              borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
              border: Border(
                top: BorderSide(color: AppSurfacePalette.of(context).border),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const _SettingsSheetHandle(),
                const SizedBox(height: 12),
                const _SettingsItem(
                  icon: Icons.notifications_none,
                  label: 'Notifikácie',
                ),
                const SizedBox(height: 8),
                const _SettingsItem(
                  icon: Icons.lock_outline,
                  label: 'Súkromie a dáta',
                ),
                const SizedBox(height: 8),
                const _SettingsItem(
                  icon: Icons.language,
                  label: 'Jazyk aplikácie',
                ),
                const SizedBox(height: 8),
                _SettingsItem(
                  icon: Icons.palette_outlined,
                  label: 'Vzhľad aplikácie',
                  onTap: () {
                    Navigator.of(sheetContext).pop();
                    showModalBottomSheet<void>(
                      context: context,
                      backgroundColor: Colors.transparent,
                      isScrollControlled: true,
                      builder: (_) => const AppAppearancePicker(),
                    );
                  },
                ),
                const SizedBox(height: 8),
                const _SettingsItem(icon: Icons.person_outline, label: 'Účet'),
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final user = _auth.currentUser;
    final displayName = (user?.displayName?.trim().isNotEmpty ?? false)
        ? user!.displayName!.trim()
        : 'Používateľ';
    final email = (user?.email?.trim().isNotEmpty ?? false)
        ? user!.email!
        : null;

    return Scaffold(
      body: Container(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              AppSurfacePalette.of(context).bgTop,
              AppSurfacePalette.of(context).bgMid,
              AppSurfacePalette.of(context).bgBottom,
            ],
          ),
        ),
        child: SafeArea(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
            children: [
              _ProfileHeader(displayName: displayName, email: email),
              const SizedBox(height: 18),
              if (ootdCreditDemoEnabled) ...[
                _SectionCard(
                  icon: Icons.account_balance_wallet_outlined,
                  title: 'OOTD kredity',
                  subtitle: 'Odporúčania, peňaženka a poukážky • test',
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const OotdCreditDemoScreen(),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
              ],
              _SectionCard(
                icon: Icons.style_outlined,
                title: 'Štýlové preferencie',
                subtitle: 'Farby, obľúbené kúsky a celkový štýl.',
                onTap: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const StylePreferencesScreen(),
                    ),
                  );
                },
              ),
              const SizedBox(height: 12),
              _SectionCard(
                icon: Icons.workspace_premium_outlined,
                title: 'Premium',
                subtitle: 'Správa predplatného a výhody členstva.',
                onTap: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const PremiumScreen(),
                    ),
                  );
                },
              ),
              const SizedBox(height: 12),
              _SectionCard(
                icon: Icons.settings_outlined,
                title: 'Nastavenia',
                subtitle: 'Jazyk, vzhľad aplikácie a preferencie.',
                onTap: _openSettingsSheet,
              ),
              const SizedBox(height: 12),
              _SectionCard(
                icon: Icons.logout_rounded,
                title: 'Odhlásiť sa',
                subtitle: _isSigningOut
                    ? 'Prebieha odhlasovanie...'
                    : 'Bezpečne odhlásiť aktuálny účet.',
                trailing: _isSigningOut
                    ? SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          valueColor: AlwaysStoppedAnimation<Color>(
                            AppSurfacePalette.of(context).accent,
                          ),
                        ),
                      )
                    : Icon(
                        Icons.arrow_forward_ios_rounded,
                        size: 14,
                        color: AppSurfacePalette.of(context).textSecondary,
                      ),
                onTap: _confirmSignOut,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ProfileHeader extends StatelessWidget {
  const _ProfileHeader({required this.displayName, required this.email});

  final String displayName;
  final String? email;

  @override
  Widget build(BuildContext context) {
    final initials = displayName.isNotEmpty
        ? displayName.trim().substring(0, 1).toUpperCase()
        : 'P';

    return ClipRRect(
      borderRadius: BorderRadius.circular(20),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 12, sigmaY: 12),
        child: Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: AppSurfacePalette.of(
              context,
            ).scrimInk.withValues(alpha: 0.06),
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: AppSurfacePalette.of(context).border),
            boxShadow: [
              BoxShadow(
                color: AppSurfacePalette.of(
                  context,
                ).accent.withValues(alpha: 0.200),
                blurRadius: 18,
                offset: Offset(0, 8),
              ),
            ],
          ),
          child: Row(
            children: [
              Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      AppSurfacePalette.of(context).accent,
                      AppSurfacePalette.of(context).accentSoft,
                    ],
                  ),
                  border: Border.all(
                    color: AppSurfacePalette.of(
                      context,
                    ).scrimInk.withValues(alpha: 0.12),
                  ),
                ),
                alignment: Alignment.center,
                child: Text(
                  initials,
                  style: TextStyle(
                    color: AppSurfacePalette.of(context).onAccent,
                    fontSize: 24,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Profil',
                      style: TextStyle(
                        color: AppSurfacePalette.of(context).accent,
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      displayName,
                      style: TextStyle(
                        color: AppSurfacePalette.of(context).textPrimary,
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    if (email != null) ...[
                      const SizedBox(height: 4),
                      Text(
                        email!,
                        style: TextStyle(
                          color: AppSurfacePalette.of(context).textSecondary,
                          fontSize: 13,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({
    required this.icon,
    required this.title,
    required this.subtitle,
    this.trailing,
    this.onTap,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 10, sigmaY: 10),
        child: Material(
          color: AppSurfacePalette.of(context).scrimInk.withValues(alpha: 0.05),
          borderRadius: BorderRadius.circular(16),
          child: InkWell(
            onTap: onTap,
            child: Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: AppSurfacePalette.of(context).border),
              ),
              child: Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      color: AppSurfacePalette.of(
                        context,
                      ).accent.withValues(alpha: 0.149),
                      border: Border.all(
                        color: AppSurfacePalette.of(
                          context,
                        ).accent.withValues(alpha: 0.267),
                      ),
                    ),
                    alignment: Alignment.center,
                    child: Icon(
                      icon,
                      color: AppSurfacePalette.of(context).accent,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          style: TextStyle(
                            color: AppSurfacePalette.of(context).textPrimary,
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          subtitle,
                          style: TextStyle(
                            color: AppSurfacePalette.of(context).textSecondary,
                            fontSize: 12.5,
                          ),
                        ),
                      ],
                    ),
                  ),
                  trailing ??
                      Icon(
                        Icons.chevron_right_rounded,
                        color: AppSurfacePalette.of(context).textSecondary,
                      ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SettingsSheetHandle extends StatelessWidget {
  const _SettingsSheetHandle();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 42,
      height: 4,
      decoration: BoxDecoration(
        color: AppSurfacePalette.of(context).scrimInk.withValues(alpha: 0.22),
        borderRadius: BorderRadius.circular(999),
      ),
    );
  }
}

class _SettingsItem extends StatelessWidget {
  const _SettingsItem({required this.icon, required this.label, this.onTap});

  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(14),
        color: AppSurfacePalette.of(context).scrimInk.withValues(alpha: 0.04),
        border: Border.all(color: AppSurfacePalette.of(context).border),
      ),
      child: ListTile(
        leading: Icon(icon, color: AppSurfacePalette.of(context).accent),
        title: Text(
          label,
          style: TextStyle(
            color: AppSurfacePalette.of(context).textPrimary,
            fontWeight: FontWeight.w600,
          ),
        ),
        trailing: Icon(
          Icons.chevron_right_rounded,
          color: AppSurfacePalette.of(context).textSecondary,
        ),
        onTap:
            onTap ??
            () {
              Navigator.of(context).pop();
              ScaffoldMessenger.of(
                context,
              ).showSnackBar(SnackBar(content: Text('$label pripravujeme.')));
            },
      ),
    );
  }
}
