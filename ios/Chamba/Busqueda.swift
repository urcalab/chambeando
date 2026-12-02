import SwiftUI

/// Tu búsqueda: lo que Chamba tiene guardado, en palabras simples. Se cambia hablando con Chamba.
struct Busqueda: View {
    @EnvironmentObject private var estado: Estado

    private static let tipos = ["practica": "Práctica", "part_time": "Part-time", "full_time": "Jornada completa"]
    private static let modalidades = ["presencial": "Presencial", "hibrido": "Híbrido", "remoto": "Remoto"]

    var body: some View {
        let perfil = estado.yo?.perfil
        List {
            if let perfil {
                Section {
                    ForEach(filas(perfil), id: \.titulo) { fila in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(fila.titulo).font(.subheadline).foregroundStyle(.secondary)
                            Text(fila.valor)
                        }
                        .padding(.vertical, 2)
                    }
                }
            } else {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Todavía no le cuentas a Chamba qué buscas").font(.headline)
                        Text("Con lo que le cuentes (qué estudias o quieres hacer, qué tipo de trabajo y dónde), revisa cada hora los portales y te avisa cuando aparece algo para ti.")
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
            }
            Section {
                // Se cambia hablando con Chamba: vuelve al chat.
                Button { estado.ruta = [] } label: {
                    Label(perfil == nil ? "Hablar con Chamba" : "Cambiarla con Chamba", systemImage: "bubble.left.and.bubble.right")
                }
            }
        }
        .navigationTitle("Tu búsqueda")
        .refreshable { await estado.refrescar() }
    }

    private func filas(_ p: Perfil) -> [(titulo: String, valor: String)] {
        func lista(_ valores: [String]?, _ nombres: [String: String] = [:]) -> String {
            (valores ?? []).map { nombres[$0] ?? $0 }.joined(separator: ", ")
        }
        let primerTrabajo = p.primerTrabajo.map { $0 ? "Sí" : "No, ya he trabajado" }
        let sueldo = p.sueldoMinimo.map { "$" + Int($0).formatted() }
        return [
            ("Qué buscas", p.resumen ?? ""),
            ("Estudios", p.estudios ?? ""),
            ("Primer trabajo", primerTrabajo ?? ""),
            ("Tipo de trabajo", lista(p.tipos, Self.tipos)),
            ("Cargos", lista(p.cargos)),
            ("Dónde", [lista(p.regiones), lista(p.comunas)].filter { !$0.isEmpty }.joined(separator: " · ")),
            ("Modalidad", lista(p.modalidades, Self.modalidades)),
            ("Sueldo mínimo", sueldo ?? ""),
            ("No quieres", lista(p.excluir)),
        ].filter { !$0.1.isEmpty }
    }
}
