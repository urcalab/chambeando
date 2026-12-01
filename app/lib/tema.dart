import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Los colores de holachamba.com (site/index.html), para que la app se vea igual que la página.
class Marca {
  static const papel = Color(0xFFF2F5F1);
  static const superficie = Colors.white;
  static const tinta = Color(0xFF12241F);
  static const apagado = Color(0xFF54655F);
  static const linea = Color(0xFFD5DDD7);
  static const destacado = Color(0xFFFFD94A);
  static const burbujaYo = Color(0xFFD6F3C4);
  static const fondoChat = Color(0xFFE6EBE3);
  static const peligro = Color(0xFFB3261E);
}

/// Bricolage Grotesque para títulos e Instrument Sans para el texto, como en la página.
TextStyle titular(
  double size, {
  FontWeight weight = FontWeight.w700,
  Color color = Marca.tinta,
}) => GoogleFonts.bricolageGrotesque(
  fontSize: size,
  fontWeight: weight,
  color: color,
  height: 1.1,
);

ThemeData tema() {
  final base = ThemeData(
    useMaterial3: true,
    colorScheme: ColorScheme.fromSeed(
      seedColor: Marca.tinta,
      primary: Marca.tinta,
      onPrimary: Colors.white,
      secondary: Marca.destacado,
      onSecondary: Marca.tinta,
      surface: Marca.superficie,
      onSurface: Marca.tinta,
      error: Marca.peligro,
    ),
    scaffoldBackgroundColor: Marca.papel,
  );
  final texto = base.textTheme.apply(
    fontFamily: GoogleFonts.instrumentSans().fontFamily,
    bodyColor: Marca.tinta,
    displayColor: Marca.tinta,
  );
  return base.copyWith(
    textTheme: texto,
    appBarTheme: AppBarTheme(
      backgroundColor: Marca.papel,
      foregroundColor: Marca.tinta,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: titular(24),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: Marca.superficie,
      indicatorColor: Marca.destacado,
      labelTextStyle: WidgetStatePropertyAll(
        texto.labelMedium?.copyWith(fontWeight: FontWeight.w600),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: Marca.tinta,
        foregroundColor: Colors.white,
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: texto.titleMedium?.copyWith(fontWeight: FontWeight.w600),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: Marca.tinta,
        side: const BorderSide(color: Marca.linea),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Marca.superficie,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: Marca.linea),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: Marca.linea),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: Marca.tinta, width: 1.5),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
    ),
    cardTheme: CardThemeData(
      color: Marca.superficie,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: Marca.linea),
      ),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: Marca.superficie,
      side: const BorderSide(color: Marca.linea),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      labelStyle: texto.bodyMedium,
    ),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
  );
}

/// El logo de la página: HolaChamba.com en el destacado amarillo, con el .com más liviano (site/index.html, .brand).
class Logo extends StatelessWidget {
  const Logo({super.key, this.size = 30});
  final double size;

  @override
  Widget build(BuildContext context) {
    final estilo = titular(
      size,
      weight: FontWeight.w800,
    ).copyWith(letterSpacing: -0.02 * size, height: 1);
    return Container(
      padding: EdgeInsets.fromLTRB(
        size * 0.4,
        size * 0.28,
        size * 0.4,
        size * 0.31,
      ),
      decoration: BoxDecoration(
        color: Marca.destacado,
        borderRadius: BorderRadius.circular(size * 0.19),
      ),
      child: Text.rich(
        TextSpan(
          style: estilo,
          children: [
            const TextSpan(text: 'HolaChamba'),
            TextSpan(
              text: '.com',
              style: estilo.copyWith(fontWeight: FontWeight.w500),
            ),
          ],
        ),
      ),
    );
  }
}
