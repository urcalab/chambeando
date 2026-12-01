import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'estado.dart';
import 'pantallas/chat.dart';
import 'pantallas/entrar.dart';
import 'pantallas/perfil.dart';
import 'push.dart';
import 'tema.dart';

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
        title: 'Hola Chamba',
        debugShowCheckedModeBanner: false,
        theme: tema(),
        locale: const Locale('es'),
        supportedLocales: const [Locale('es')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: ListenableBuilder(
          listenable: estado,
          builder: (_, _) {
            if (estado.cargando) {
              return const Scaffold(body: Center(child: Logo()));
            }
            return estado.conSesion ? const Inicio() : const Entrar();
          },
        ),
      ),
    );
  }
}

/// Las dos pestañas: el chat con Chamba y Mi perfil, con la búsqueda, el historial de avisos y la cuenta.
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

  /// Al volver a la app se renueva el token del chat y se releen los avisos.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    final estado = EstadoScope.of(context);
    estado.refrescar();
    if (estado.pestana == Pestana.perfil) estado.ir(Pestana.perfil);
  }

  @override
  Widget build(BuildContext context) {
    final estado = EstadoScope.of(context);
    // Las notificaciones se piden cuando ya hay una búsqueda: antes no hay nada que avisar.
    // Al tocar la notificación de avisos nuevos se abre Mi perfil, donde está el historial.
    if (estado.perfil != null) {
      Push.registrar(estado.api, () => estado.ir(Pestana.perfil));
    }
    return Scaffold(
      body: IndexedStack(
        index: estado.pestana.index,
        children: const [Chat(), Perfil()],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: estado.pestana.index,
        onDestinationSelected: (i) => estado.ir(Pestana.values[i]),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.chat_bubble_outline),
            selectedIcon: Icon(Icons.chat_bubble),
            label: 'Chamba',
          ),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            selectedIcon: Icon(Icons.person),
            label: 'Mi perfil',
          ),
        ],
      ),
    );
  }
}
