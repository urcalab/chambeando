import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'estado.dart';
import 'pantallas/chat.dart';
import 'pantallas/entrar.dart';
import 'pantallas/ficha.dart';
import 'push.dart';
import 'tema.dart';

/// Para abrir el historial al tocar una notificación, venga de donde venga.
final navegador = GlobalKey<NavigatorState>();

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Push.iniciar();
  final estado = Estado();
  runApp(HolaChamba(estado: estado));
  await estado.iniciar();
}

class HolaChamba extends StatelessWidget {
  const HolaChamba({super.key, required this.estado});
  final Estado estado;

  @override
  Widget build(BuildContext context) {
    return EstadoScope(
      estado: estado,
      child: MaterialApp(
        title: 'Chamba',
        navigatorKey: navegador,
        debugShowCheckedModeBanner: false,
        theme: tema(),
        locale: const Locale('es'),
        supportedLocales: const [Locale('es')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: ListenableBuilder(
          listenable: estado,
          builder: (_, _) {
            if (estado.cargando) return const Scaffold(body: Center(child: Logo()));
            return estado.conSesion ? const Inicio() : const Entrar();
          },
        ),
      ),
    );
  }
}

/// Con sesión, la app es el chat con Chamba; el resto está en el menú lateral (pantallas/menu.dart).
class Inicio extends StatefulWidget {
  const Inicio({super.key});

  @override
  State<Inicio> createState() => _InicioState();
}

class _InicioState extends State<Inicio> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// Al volver a la app se renueva el token del chat y se vuelve a contar los avisos nuevos.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) EstadoScope.of(context).refrescar();
  }

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    // Las notificaciones se piden cuando ya hay una búsqueda: antes no hay nada que avisar. Tocar la de avisos nuevos
    // abre el historial.
    if (estado.perfil != null) {
      Push.registrar(estado.api, () {
        final nav = navegador.currentState;
        if (nav != null) abrirHistorial(nav);
      });
    }
    return const Chat();
  }
}
