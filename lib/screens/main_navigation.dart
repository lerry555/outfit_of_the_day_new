import 'dart:async';

import 'package:flutter/material.dart';

import 'home_screen.dart';
import 'wardrobe_screen.dart';
import 'add_clothing_screen.dart';
import 'stylist_chat_screen.dart';
import '../Services/app_notification_router.dart';
import '../Services/fcm_service.dart';
import '../Services/share_intent_service.dart';
import '../Services/stylist_notification_intent.dart';
import '../utils/wardrobe_image_url_priority.dart';

/// IndexedStack index of [StylistChatScreen] inside [MainNavigation].
const int kStylistIndexedStackIndex = 2;

/// Bottom-bar index of the AI Stylist item (Add is 2 and does not switch stack).
const int kStylistBottomBarIndex = 3;

class MainNavigation extends StatefulWidget {
  const MainNavigation({Key? key}) : super(key: key);

  @override
  State<MainNavigation> createState() => _MainNavigationState();
}

class _MainNavigationState extends State<MainNavigation> {
  static const Color _goldTop = Color(0xFFC8A36A);
  static const Color _goldBottom = Color(0xFF9D7C4C);
  static const Color _goldBorder = Color(0x73C8A36A);
  static const Color _darkText = Color(0xFF191512);

  int _currentIndex = 0;

  /// Hidden tabs are created only when first selected. IndexedStack lays out
  /// every supplied child, so eager creation used to start Home, Wardrobe and
  /// Stylist bootstraps together during the first interactive frame.
  late final List<Widget?> _screens;

  @override
  void initState() {
    super.initState();

    _screens = <Widget?>[const HomeScreen(), null, null];

    setWardrobeCardImageLoggingEnabled(false);

    AppNotificationRouter.instance.attachStylistTabSink(
      _selectStylistFromNotification,
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      ShareIntentService.start(context);
      AppNotificationRouter.instance.flushPending();
      // Registration may perform platform/network work. Do it after the
      // first frame, never while the initial route is becoming interactive.
      unawaited(FcmService.instance.init());
    });
  }

  @override
  void dispose() {
    AppNotificationRouter.instance.detachStylistTabSink();
    super.dispose();
  }

  void _selectStylistFromNotification(StylistNotificationIntent intent) {
    unawaited(_onTabTapped(kStylistBottomBarIndex));
  }

  Future<void> _onTabTapped(int index) async {
    if (index == 2) {
      await AddClothingScreen.openFromPicker(context);
      return;
    }

    final screenIndex = index == kStylistBottomBarIndex
        ? kStylistIndexedStackIndex
        : index;
    setWardrobeCardImageLoggingEnabled(screenIndex == 1);
    _ensureScreenCreated(screenIndex);
    setState(() {
      _currentIndex = screenIndex;
    });
  }

  Widget _ensureScreenCreated(int index) {
    final existing = _screens[index];
    if (existing != null) return existing;
    final created = switch (index) {
      1 => const WardrobeScreen(),
      kStylistIndexedStackIndex => const StylistChatScreen(),
      _ => const SizedBox.shrink(),
    };
    _screens[index] = created;
    return created;
  }

  @override
  Widget build(BuildContext context) {
    final indexedChildren = List<Widget>.generate(
      _screens.length,
      (index) => index == _currentIndex
          ? _ensureScreenCreated(index)
          : (_screens[index] ?? const SizedBox.shrink()),
      growable: false,
    );
    return PopScope(
      canPop: false,
      onPopInvoked: (didPop) {
        if (didPop) return;

        if (_currentIndex != 0) {
          setState(() {
            _currentIndex = 0;
          });
        } else {
          Navigator.of(context).maybePop();
        }
      },
      child: Scaffold(
        body: IndexedStack(index: _currentIndex, children: indexedChildren),
        bottomNavigationBar: Container(
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [_goldTop, _goldBottom],
            ),
            boxShadow: [
              BoxShadow(
                color: _goldTop.withOpacity(0.26),
                blurRadius: 16,
                offset: const Offset(0, -4),
              ),
            ],
            border: Border(top: BorderSide(color: _goldBorder, width: 1)),
          ),
          child: Theme(
            data: Theme.of(context).copyWith(
              canvasColor: Colors.transparent,
              splashColor: Colors.transparent,
              highlightColor: Colors.transparent,
            ),
            child: BottomNavigationBar(
              currentIndex: _currentIndex,
              onTap: _onTabTapped,
              type: BottomNavigationBarType.fixed,
              backgroundColor: Colors.transparent,
              elevation: 0,
              selectedItemColor: _darkText,
              unselectedItemColor: _darkText.withOpacity(0.65),
              selectedFontSize: 12,
              unselectedFontSize: 12,
              showUnselectedLabels: true,
              items: const [
                BottomNavigationBarItem(
                  icon: Icon(Icons.home_outlined),
                  activeIcon: Icon(Icons.home),
                  label: 'Domov',
                ),
                BottomNavigationBarItem(
                  icon: Icon(Icons.checkroom_outlined),
                  activeIcon: Icon(Icons.checkroom),
                  label: 'Šatník',
                ),
                BottomNavigationBarItem(
                  icon: Icon(Icons.add_circle_outline_rounded),
                  activeIcon: Icon(Icons.add_circle_rounded),
                  label: 'Pridať',
                ),
                BottomNavigationBarItem(
                  icon: Icon(Icons.face_retouching_natural_rounded),
                  activeIcon: Icon(Icons.face_retouching_natural_rounded),
                  label: 'AI Stylista',
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
