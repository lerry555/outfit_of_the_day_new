import 'package:flutter/material.dart';

/// The visual tokens used by the dark, editorial part of the application.
///
/// Keeping a theme as data means adding a new colourway never requires copying
/// a screen or its business logic.
@immutable
class AppColorTheme {
  const AppColorTheme({
    required this.id,
    required this.name,
    required this.description,
    required this.bgTop,
    required this.bgMid,
    required this.bgBottom,
    required this.surface,
    required this.surfaceSoft,
    required this.surfaceElevated,
    required this.textPrimary,
    required this.textSecondary,
    required this.accent,
    required this.accentSoft,
    required this.accentGlow,
    required this.border,
    required this.navigationText,
    this.isLight = false,
    this.navigationTop,
    this.navigationBottom,
    this.glassTint,
  });

  final String id;
  final String name;
  final String description;
  final Color bgTop;
  final Color bgMid;
  final Color bgBottom;
  final Color surface;
  final Color surfaceSoft;
  final Color surfaceElevated;
  final Color textPrimary;
  final Color textSecondary;
  final Color accent;
  final Color accentSoft;
  final Color accentGlow;
  final Color border;
  final Color navigationText;
  final bool isLight;
  final Color? navigationTop, navigationBottom, glassTint;

  List<Color> get previewColors => [bgTop, bgMid, accent];
}

abstract final class AppThemes {
  static const ivoryAtelier = AppColorTheme(
    id: 'ivory_atelier',
    name: 'Svetlý butik',
    description: 'Slonová kosť, šampanské sklo a jemné zlaté detaily.',
    bgTop: Color(0xFFFAF1E5),
    bgMid: Color(0xFFEBDCC8),
    bgBottom: Color(0xFFF5EADC),
    surface: Color(0xFFFFF8EE),
    surfaceSoft: Color(0xFFF5E8D8),
    surfaceElevated: Color(0xFFFFFCF7),
    textPrimary: Color(0xFF332316),
    textSecondary: Color(0xFF5F4B37),
    accent: Color(0xFF805824),
    accentSoft: Color(0xFFAB7B43),
    accentGlow: Color(0x338F6738),
    border: Color(0x48835F35),
    navigationText: Color(0xFF3B2A19),
    navigationTop: Color(0xFFF5E8D8),
    navigationBottom: Color(0xFFE9D9C3),
    glassTint: Color(0xFFCAB28C),
    isLight: true,
  );
  static const emeraldAtelier = AppColorTheme(
    id: 'emerald_atelier',
    name: 'Smaragdový salón',
    description: 'Smaragdová stena, mätové sklo a šampanské detaily.',
    bgTop: Color(0xFF0F3328),
    bgMid: Color(0xFF174237),
    bgBottom: Color(0xFF0C2C24),
    surface: Color(0xFF173B30),
    surfaceSoft: Color(0xFF1D4B3D),
    surfaceElevated: Color(0xFF27594A),
    textPrimary: Color(0xFFFFF3DC),
    textSecondary: Color(0xFFC2D6C9),
    accent: Color(0xFFE5C991),
    accentSoft: Color(0xFFB09865),
    accentGlow: Color(0x55CDB485),
    border: Color(0x5898BDA9),
    navigationText: Color(0xFFF4E4C6),
    navigationTop: Color(0xFF1A4437),
    navigationBottom: Color(0xFF10342B),
    glassTint: Color(0xFF69A98E),
  );
  static const iceAtelier = AppColorTheme(
    id: 'ice_atelier',
    name: 'Ľadové sklo',
    description: 'Svetlá ľadovomodrá, striebro a matné sklo.',
    bgTop: Color(0xFFEAF2F9),
    bgMid: Color(0xFFC7D9E7),
    bgBottom: Color(0xFFE0EDF5),
    surface: Color(0xFFF2F7FC),
    surfaceSoft: Color(0xFFDCE9F3),
    surfaceElevated: Color(0xFFF9FCFF),
    textPrimary: Color(0xFF19354B),
    textSecondary: Color(0xFF3D586C),
    accent: Color(0xFF396581),
    accentSoft: Color(0xFF658BA4),
    accentGlow: Color(0x33497F9E),
    border: Color(0x4F537893),
    navigationText: Color(0xFF203D53),
    navigationTop: Color(0xFFE5EFF6),
    navigationBottom: Color(0xFFC4D7E6),
    glassTint: Color(0xFF8DAFC7),
    isLight: true,
  );

  static const obsidianGold = AppColorTheme(
    id: 'obsidian_gold',
    name: 'Obsidian Gold',
    description: '─îierna a zlato. Nad─Źasov├í klasika.',
    bgTop: Color(0xFF111111),
    bgMid: Color(0xFF0C0C0D),
    bgBottom: Color(0xFF080809),
    surface: Color(0xFF151517),
    surfaceSoft: Color(0xFF1B1B1F),
    surfaceElevated: Color(0xFF242329),
    textPrimary: Color(0xFFF1F0EC),
    textSecondary: Color(0xFFAAA59B),
    accent: Color(0xFFC8A36A),
    accentSoft: Color(0xFF9D7C4C),
    accentGlow: Color(0x66C8A36A),
    border: Color(0x26FFFFFF),
    navigationText: Color(0xFF191512),
  );
  static const emeraldLuxe = AppColorTheme(
    id: 'emerald_luxe',
    name: 'Emerald Luxe',
    description: 'Smaragdov├í a champagne. Svie┼ża elegancia.',
    bgTop: Color(0xFF0A241A),
    bgMid: Color(0xFF071A13),
    bgBottom: Color(0xFF04100B),
    surface: Color(0xFF10281E),
    surfaceSoft: Color(0xFF153326),
    surfaceElevated: Color(0xFF1C4030),
    textPrimary: Color(0xFFF5F2E8),
    textSecondary: Color(0xFFAABDAE),
    accent: Color(0xFFD7B56D),
    accentSoft: Color(0xFF9AA878),
    accentGlow: Color(0x66D7B56D),
    border: Color(0x3374B89A),
    navigationText: Color(0xFF102419),
  );
  static const midnightBlue = AppColorTheme(
    id: 'midnight_blue',
    name: 'Midnight Blue',
    description: 'N├ímorn├şcka a ─żadovo modr├í. ─îist├Ż modern├Ż vzh─żad.',
    bgTop: Color(0xFF07182F),
    bgMid: Color(0xFF061222),
    bgBottom: Color(0xFF030A14),
    surface: Color(0xFF0B1D35),
    surfaceSoft: Color(0xFF102642),
    surfaceElevated: Color(0xFF173455),
    textPrimary: Color(0xFFF1F6FF),
    textSecondary: Color(0xFF9AB5D8),
    accent: Color(0xFF58A6FF),
    accentSoft: Color(0xFF3477C9),
    accentGlow: Color(0x6658A6FF),
    border: Color(0x3358A6FF),
    navigationText: Color(0xFF071A34),
  );
  static const roseNoir = AppColorTheme(
    id: 'rose_noir',
    name: 'Ros├ę Noir',
    description: 'V├şnov├í a rose-gold. Tepl├í fashion atmosf├ęra.',
    bgTop: Color(0xFF321116),
    bgMid: Color(0xFF230C10),
    bgBottom: Color(0xFF150609),
    surface: Color(0xFF35151A),
    surfaceSoft: Color(0xFF441B22),
    surfaceElevated: Color(0xFF59232D),
    textPrimary: Color(0xFFFFF1EC),
    textSecondary: Color(0xFFD3AAA8),
    accent: Color(0xFFE69A91),
    accentSoft: Color(0xFFB86E6E),
    accentGlow: Color(0x66E69A91),
    border: Color(0x33E69A91),
    navigationText: Color(0xFF341216),
  );
  static const velvetViolet = AppColorTheme(
    id: 'velvet_violet',
    name: 'Velvet Violet',
    description: 'Tmav├í fialov├í a lilac. Jemn├í kreativita.',
    bgTop: Color(0xFF21112F),
    bgMid: Color(0xFF160B22),
    bgBottom: Color(0xFF0C0613),
    surface: Color(0xFF261637),
    surfaceSoft: Color(0xFF321D49),
    surfaceElevated: Color(0xFF42265F),
    textPrimary: Color(0xFFF8F0FF),
    textSecondary: Color(0xFFC5A8D6),
    accent: Color(0xFFC68AF0),
    accentSoft: Color(0xFF9062B3),
    accentGlow: Color(0x66C68AF0),
    border: Color(0x33C68AF0),
    navigationText: Color(0xFF241032),
  );
  static const graphiteCopper = AppColorTheme(
    id: 'graphite_copper',
    name: 'Graphite Copper',
    description: 'Grafit a me─Ć. Decentn├Ż, v├Żrazn├Ż luxus.',
    bgTop: Color(0xFF1B1A1A),
    bgMid: Color(0xFF111111),
    bgBottom: Color(0xFF090909),
    surface: Color(0xFF202020),
    surfaceSoft: Color(0xFF292725),
    surfaceElevated: Color(0xFF35312E),
    textPrimary: Color(0xFFFFF4E9),
    textSecondary: Color(0xFFC5AEA0),
    accent: Color(0xFFE48A4A),
    accentSoft: Color(0xFFAD6133),
    accentGlow: Color(0x66E48A4A),
    border: Color(0x33E48A4A),
    navigationText: Color(0xFF201713),
  );
  static const petrolCoral = AppColorTheme(
    id: 'petrol_coral',
    name: 'Petrol Coral',
    description: 'Petrolejov├í a koralov├í. Svie┼ża rovnov├íha.',
    bgTop: Color(0xFF06313B),
    bgMid: Color(0xFF04242D),
    bgBottom: Color(0xFF02151C),
    surface: Color(0xFF083440),
    surfaceSoft: Color(0xFF0B4350),
    surfaceElevated: Color(0xFF105463),
    textPrimary: Color(0xFFF0F9F8),
    textSecondary: Color(0xFFA8C5C5),
    accent: Color(0xFFFF8979),
    accentSoft: Color(0xFFC85F58),
    accentGlow: Color(0x66FF8979),
    border: Color(0x33FF8979),
    navigationText: Color(0xFF0A2A31),
  );
  static const forestMint = AppColorTheme(
    id: 'forest_mint',
    name: 'Forest Mint',
    description: 'Lesn├í zelen├í a m├Ąta. Pokojn├í pr├şrodn├í elegancia.',
    bgTop: Color(0xFF102B20),
    bgMid: Color(0xFF0A1E16),
    bgBottom: Color(0xFF05100B),
    surface: Color(0xFF142F23),
    surfaceSoft: Color(0xFF1B3B2D),
    surfaceElevated: Color(0xFF254B39),
    textPrimary: Color(0xFFF1F6EC),
    textSecondary: Color(0xFFADC4B1),
    accent: Color(0xFFB6DDB9),
    accentSoft: Color(0xFF79A783),
    accentGlow: Color(0x66B6DDB9),
    border: Color(0x33B6DDB9),
    navigationText: Color(0xFF122B20),
  );
  static const iceAurora = AppColorTheme(
    id: 'ice_aurora',
    name: 'Ice Aurora',
    description: 'Arktick├í modr├í a striebro. Zimn├í no─Źn├í ┼żiara.',
    bgTop: Color(0xFF082142),
    bgMid: Color(0xFF061833),
    bgBottom: Color(0xFF020B1A),
    surface: Color(0xFF0B294D),
    surfaceSoft: Color(0xFF10365F),
    surfaceElevated: Color(0xFF174875),
    textPrimary: Color(0xFFF1FBFF),
    textSecondary: Color(0xFFA9D7EA),
    accent: Color(0xFF8DE7FF),
    accentSoft: Color(0xFF55AFC8),
    accentGlow: Color(0x668DE7FF),
    border: Color(0x338DE7FF),
    navigationText: Color(0xFF08233D),
  );
  static const autumnEmber = AppColorTheme(
    id: 'autumn_ember',
    name: 'Autumn Ember',
    description: 'Ga┼ítanov├í, terakota a jant├ír. Hrejiv├í jese┼ł.',
    bgTop: Color(0xFF3B170C),
    bgMid: Color(0xFF281006),
    bgBottom: Color(0xFF160803),
    surface: Color(0xFF3A190C),
    surfaceSoft: Color(0xFF4C210F),
    surfaceElevated: Color(0xFF633019),
    textPrimary: Color(0xFFFFF1DE),
    textSecondary: Color(0xFFD7AE85),
    accent: Color(0xFFFFA23C),
    accentSoft: Color(0xFFC76A20),
    accentGlow: Color(0x66FFA23C),
    border: Color(0x33FFA23C),
    navigationText: Color(0xFF3B190C),
  );

  static const all = <AppColorTheme>[
    obsidianGold,
    emeraldLuxe,
    midnightBlue,
    roseNoir,
    velvetViolet,
    graphiteCopper,
    petrolCoral,
    forestMint,
    iceAurora,
    autumnEmber,
    ivoryAtelier,
    emeraldAtelier,
    iceAtelier,
  ];
  static AppColorTheme byId(String? id) {
    for (final theme in all) {
      if (theme.id == id) return theme;
    }
    return obsidianGold;
  }
}
