import '../app/app_appearance.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import 'home_screen.dart';
import 'wardrobe_screen.dart';
import 'add_clothing_screen.dart';
import 'stylist_chat_screen.dart';
import 'shopping/wishlist_web_screen.dart';
import 'shopping/marketplace_screen.dart';
import '../models/shopping_ui_feature_flags.dart';
import '../Services/app_notification_router.dart';
import '../Services/fcm_service.dart';
import '../Services/share_intent_service.dart';
import '../Services/stylist_notification_intent.dart';
import '../utils/wardrobe_image_url_priority.dart';
import '../widgets/showroom_icon.dart';

/// IndexedStack index of [StylistChatScreen] inside [MainNavigation].
const int kStylistIndexedStackIndex = 2;

/// Bottom-bar index of the AI Stylist item (Add is 2 and does not switch stack).
const int kStylistBottomBarIndex = 3;
const int kWishlistStackIndex = 3;
const int kWishlistBottomBarIndex = 4;
const int kMarketplaceStackIndex = 4;
const int kMarketplaceBottomBarIndex = 4;

class MainNavigation extends StatefulWidget {
  const MainNavigation({Key? key}) : super(key: key);

  @override
  State<MainNavigation> createState() => _MainNavigationState();
}

class _MainNavigationState extends State<MainNavigation> {
  int _currentIndex = 0;

  /// Construct expensive tabs only on first use. They are deliberately not
  /// retained as offstage [IndexedStack] children: an offstage Home plus an
  /// offstage Wardrobe still owns their live image streams and decoded camera
  /// bitmaps. On constrained Android devices that grew native memory until
  /// input dispatch could time out after repeated tab/detail navigation.
  late final List<Widget?> _screens;

  @override
  void initState() {
    super.initState();

    _screens = <Widget?>[const HomeScreen(), null, null, null, null];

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
        : index == kMarketplaceBottomBarIndex
        ? (ShoppingUiFeatureFlags.mayExposeMarketplace
              ? kMarketplaceStackIndex
              : kWishlistStackIndex)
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
      kWishlistStackIndex => const WishlistWebScreen(),
      kMarketplaceStackIndex => const MarketplaceScreen(),
      _ => const SizedBox.shrink(),
    };
    _screens[index] = created;
    return created;
  }

  @override
  Widget build(BuildContext context) {
    // Keep exactly one image-heavy tab mounted. Its Firestore stream resumes
    // normally when revisited, while inactive tabs release their decoded
    // images instead of competing for the Android UI process memory.
    final activeScreen = _ensureScreenCreated(_currentIndex);
    final appearance = WardrobeAppearance.of(context);
    final original = appearance.originalTheme;
    final showroom = _currentIndex == 1;
    final navTop = original?.navigationTop ?? appearance.fillAccent;
    final navBottom =
        original?.navigationBottom ??
        original?.accentSoft ??
        const Color(0xFF9D7C4C);
    final navText = original?.navigationText ?? const Color(0xFF191512);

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
        body: activeScreen,
        bottomNavigationBar: Container(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [navTop, navBottom],
            ),
            boxShadow: [
              BoxShadow(
                color: navTop.withOpacity(0.26),
                blurRadius: 16,
                offset: const Offset(0, -4),
              ),
            ],
            border: Border(
              top: BorderSide(color: navTop.withOpacity(0.45), width: 1),
            ),
          ),
          child: Theme(
            data: Theme.of(context).copyWith(
              canvasColor: Colors.transparent,
              splashColor: Colors.transparent,
              highlightColor: Colors.transparent,
            ),
            child: BottomNavigationBar(
              currentIndex: _currentIndex == kStylistIndexedStackIndex
                  ? kStylistBottomBarIndex
                  : _currentIndex == kWishlistStackIndex
                  ? kWishlistBottomBarIndex
                  : _currentIndex == kMarketplaceStackIndex
                  ? kMarketplaceBottomBarIndex
                  : _currentIndex,
              onTap: _onTabTapped,
              type: BottomNavigationBarType.fixed,
              backgroundColor: Colors.transparent,
              elevation: 0,
              selectedItemColor: navText,
              unselectedItemColor: navText.withOpacity(0.65),
              selectedFontSize: 12,
              unselectedFontSize: 12,
              showUnselectedLabels: true,
              items: showroom
                  ? [
                      const BottomNavigationBarItem(
                        icon: ShowroomIcon(ShowroomGlyph.home),
                        label: 'Domov',
                      ),
                      BottomNavigationBarItem(
                        icon: const ShowroomIcon(ShowroomGlyph.hanger),
                        activeIcon: DecoratedBox(
                          decoration: BoxDecoration(
                            color: navText.withValues(alpha: .10),
                            borderRadius: BorderRadius.circular(9),
                          ),
                          child: const Padding(
                            padding: EdgeInsets.symmetric(
                              horizontal: 12,
                              vertical: 3,
                            ),
                            child: ShowroomIcon(ShowroomGlyph.hanger),
                          ),
                        ),
                        label: 'Šatník',
                      ),
                      const BottomNavigationBarItem(
                        icon: ShowroomIcon(ShowroomGlyph.add),
                        label: 'Pridať',
                      ),
                      const BottomNavigationBarItem(
                        icon: ShowroomIcon(ShowroomGlyph.stylist),
                        label: 'AI Stylista',
                      ),
                      if (ShoppingUiFeatureFlags.mayExposeWishlistV2 &&
                          !ShoppingUiFeatureFlags.mayExposeMarketplace)
                        const BottomNavigationBarItem(
                          icon: Icon(Icons.favorite_border_rounded),
                          activeIcon: Icon(Icons.favorite_rounded),
                          label: 'Wishlist',
                        ),
                      if (ShoppingUiFeatureFlags.mayExposeMarketplace)
                        const BottomNavigationBarItem(
                          icon: Icon(Icons.storefront_outlined),
                          activeIcon: Icon(Icons.storefront),
                          label: 'Market',
                        ),
                    ]
                  : [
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
                      if (ShoppingUiFeatureFlags.mayExposeWishlistV2 &&
                          !ShoppingUiFeatureFlags.mayExposeMarketplace)
                        const BottomNavigationBarItem(
                          icon: Icon(Icons.favorite_border_rounded),
                          activeIcon: Icon(Icons.favorite_rounded),
                          label: 'Wishlist',
                        ),
                      if (ShoppingUiFeatureFlags.mayExposeMarketplace)
                        const BottomNavigationBarItem(
                          icon: Icon(Icons.storefront_outlined),
                          activeIcon: Icon(Icons.storefront),
                          label: 'Market',
                        ),
                    ],
            ),
          ),
        ),
      ),
    );
  }
}
