const env = process.env;
const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
/** Una llave PEM que viene tal cual, con "\n" escritos, o en base64 (un secreto de una sola línea). */
const pem = (v: string) => (!v || v.includes("BEGIN") ? v.replace(/\\n/g, "\n") : Buffer.from(v, "base64").toString("utf8"));

export const config = {
  port: int(env.PORT, 8787),
  backendApiKey: env.BACKEND_API_KEY ?? "",
  /** Clave de la consola de admin (/admin/*). Vacía: la consola queda apagada. */
  adminApiKey: env.ADMIN_API_KEY ?? "",
  /** Días que se guarda el registro de llamadas a la API. */
  apiLogRetentionDays: Number.parseInt(env.API_LOG_RETENTION_DAYS ?? "180", 10),
  /** URL pública del backend, sin "/" final. Con ella los links a avisos pasan por /r/<token> para contar clics. */
  publicUrl: (env.PUBLIC_URL ?? "").replace(/\/+$/, ""),
  dbPath: env.DB_PATH ?? "data/chambeando.db",
  vatio: {
    baseUrl: env.VATIO_BASE_URL ?? "https://vatio.ai",
    workspace: env.VATIO_WORKSPACE ?? "chambeando",
    serverKey: env.VATIO_SERVER_KEY ?? "",
    template: env.VATIO_TEMPLATE ?? "nuevos_avisos_v2",
    /** La plantilla que invita a bajar la app con el link para entrar (`APP_INVITES`): un parámetro y un botón con el link. */
    inviteTemplate: env.VATIO_INVITE_TEMPLATE ?? "avisos_en_la_app_v2",
    /** La que avisa una vez a todos que Chamba ahora está solo en la app (`APP_ONLY`): sin parámetros y un botón con el link. */
    moveTemplate: env.VATIO_MOVE_TEMPLATE ?? "chamba_en_la_app",
    /** El anuncio de que Chamba ya está en el App Store (`announceIphone`): sin parámetros y un botón con el link. */
    iphoneTemplate: env.VATIO_IPHONE_TEMPLATE ?? "chamba_en_iphone",
    /** La plantilla que avisa que la búsqueda quedó en pausa porque no respondía. Sin parámetros. */
    pauseTemplate: env.VATIO_PAUSE_TEMPLATE ?? "busqueda_en_pausa",
    /** La que avisa que la búsqueda quedó en la lista de espera porque su país se cerró. Un parámetro: el país. */
    countryPauseTemplate: env.VATIO_COUNTRY_PAUSE_TEMPLATE ?? "pais_en_pausa",
  },
  llm: {
    baseUrl: env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey: env.LLM_API_KEY ?? "",
    /** Otra clave de OpenRouter: si la principal falla (sin saldo, límite de uso), se reintenta con esta. Vacía: no hay. */
    backupApiKey: env.LLM_API_KEY_BACKUP ?? "",
    /** El juez. Gemma 4 de Google desde el 30-11-2026; antes, anthropic/claude-haiku-5.5 (deliveries.model). */
    model: env.LLM_MODEL ?? "google/gemma-4-26b-a4b-it",
    /** El que saca los datos de cada aviso nuevo (facts.ts). */
    factsModel: env.FACTS_MODEL ?? "google/gemma-4-26b-a4b-it",
    /**
     * Cuánto pueden tardar guardar_preferencias y buscar_avisos, desde que llega el pedido hasta que responden. Vatio
     * corta una herramienta a los 30 s (su máximo) y 3 s quedan para la red. El juez, reintento incluido, tiene lo que
     * quede después de guardar el perfil y buscar. Si no le alcanza, se entregan los más parecidos que pasaron los
     * filtros, sin revisar. Es mejor que una herramienta que no responde: el 1 de diciembre una llegó a los 30 s y el
     * agente no supo si se había guardado. Hasta el 2 de diciembre el juez tenía 15 s; se subió para que casi todo lo
     * que se muestra pase por él, aunque la persona espere más.
     */
    interactiveBudgetMs: Number(env.LLM_INTERACTIVE_BUDGET_MS ?? 27_000),
  },
  /** La app de iOS y Android (app.ts). */
  app: {
    /**
     * La llave privada RSA (PEM, o el PEM en base64) que firma quién es cada persona para el chat de Chamba dentro de
     * la app. Vatio tiene la pública (set_auth). Vacía: la app no puede abrir el chat.
     */
    identityKey: pem(env.VATIO_IDENTITY_PRIVATE_KEY ?? ""),
    /** La cuenta de servicio de Firebase, en JSON, para las notificaciones push en Android. Vacía: sin push en Android. */
    fcmServiceAccount: env.FCM_SERVICE_ACCOUNT ?? "",
    /**
     * Apple Push directo para iOS (sin Firebase en la app), con la llave .p8 del equipo de Apple, la misma de las otras
     * apps de Urcalab. Sin la llave: sin push en iOS.
     */
    apns: {
      keyId: env.APNS_KEY_ID ?? "",
      teamId: env.APNS_TEAM_ID ?? "37AKWW8NZ2",
      key: pem(env.APNS_KEY ?? ""),
      topic: env.APNS_TOPIC ?? "com.holachamba.app",
    },
    /** Dónde viven los links para entrar a la app (holachamba.com/a/<token>, que abre la app). */
    linkBase: env.APP_LINK_BASE ?? "https://holachamba.com",
    /**
     * El secreto (whsec_) del webhook de Vatio, que firma la pregunta de identify_url: quién es cada número que escribe
     * por WhatsApp. Vacío: no se contesta y la conversación de WhatsApp queda separada de la de la app.
     */
    vatioWebhookSecret: env.VATIO_WEBHOOK_SECRET ?? "",
    /**
     * La cuenta de revisión de Apple y Google: su número y un código fijo que sirve como su link para entrar
     * (holachamba.com/a/<código>), sin WhatsApp. Desde la 1.1 la revisión no la necesita: basta Empezar. Vacíos: no hay.
     */
    demoPhone: env.APP_DEMO_PHONE ?? "",
    demoCode: env.APP_DEMO_CODE ?? "",
  },
  /**
   * Si los avisos le llegan por WhatsApp a quien no tiene la app. Cuando la app esté en las tiendas se apaga
   * (WHATSAPP_ALERTS=false): WhatsApp queda como puerta de entrada y los avisos van por push.
   */
  whatsappAlerts: env.WHATSAPP_ALERTS !== "false" && env.WHATSAPP_PAUSA !== "true",
  /**
   * Con las apps en las tiendas (APP_INVITES=true), a quien no tiene la app Chamba ya no le manda avisos por WhatsApp:
   * le manda el link para bajarla y entrar con su búsqueda ya cargada, y sus avisos lo esperan en la app (ver inviteTo
   * en notify.ts). Manda sobre WHATSAPP_ALERTS. En una conversación de WhatsApp los avisos tampoco se muestran: las
   * herramientas responden `en_la_app` con cuántos lo esperan y su link (ver `avisosInApp` en tools.ts).
   */
  appInvites: (env.APP_INVITES === "true" || env.APP_ONLY === "true") && env.WHATSAPP_PAUSA !== "true",
  /**
   * Chamba solo en la app (APP_ONLY=true), desde que las dos apps están en las tiendas: por WhatsApp ya no busca, no
   * guarda nada ni manda avisos. Cada herramienta que el agente usa en una conversación de WhatsApp responde
   * `solo_app` con el link para entrar a la app con la búsqueda cargada, y el agente le manda solo eso (ver
   * `appOnlyReply` en tools.ts). Borrar los datos sigue funcionando. Incluye APP_INVITES. A quienes ya hablaban por
   * WhatsApp se les avisa una vez con `node src/cli.ts mudanza` (ver `moveToApp` en notify.ts).
   */
  appOnly: env.APP_ONLY === "true" || env.WHATSAPP_PAUSA === "true",
  /**
   * WhatsApp en pausa (WHATSAPP_PAUSA=true), desde el 5-12-2026, porque su costo se disparó (US$152 en una semana, dos
   * tercios en respuestas): Chamba no le escribe a nadie por WhatsApp, ni avisos (como texto o plantilla), ni
   * invitaciones a la app, ni el aviso de la pausa o de la lista de espera. Sus avisos lo esperan en la app. Por
   * WhatsApp el agente solo responde el traspaso: que ahí ya no le llegan avisos y que se pase a la app (iPhone o Android) con
   * su link. Incluye APP_ONLY, salvo las invitaciones. Que el número deje de responder del
   * todo no es de aquí: es Live en el WhatsApp de Vatio (`update_whatsapp`), porque Vatio no deja al agente callarse.
   */
  whatsappPaused: env.WHATSAPP_PAUSA === "true",
  /**
   * WhatsApp cerrado a gente nueva (WHATSAPP_CERRADO=true), desde el 4-12-2026, mientras falta la app de iPhone: quien
   * ya tenía su búsqueda por WhatsApp sigue ahí hasta la mudanza, pero nadie más empieza por WhatsApp. A un número sin
   * perfil, o que ya entró a la app, cada herramienta le responde `solo_app` con el link para entrar a la app
   * (`appOnlyReply`), y Vatio no lo identifica (`vatioIdentify`): el agente lo ve como `Authenticated: no` desde el
   * primer mensaje. APP_ONLY lo incluye.
   */
  whatsappClosed: env.WHATSAPP_CERRADO === "true" || env.APP_ONLY === "true" || env.WHATSAPP_PAUSA === "true",
  /** Intervalo de ingesta y recomendaciones automáticas. */
  ingestEveryMinutes: int(env.INGEST_EVERY_MINUTES, 60),
  /** Sitios Jobint a recorrer (claves de JOBINT_SITES). */
  jobintSites: (env.JOBINT_SITES ?? "laborum,bumeran-ar,bumeran-mx,bumeran-pe,multitrabajos,konzerta,bumeran-ve")
    .split(",").map((s) => s.trim()).filter(Boolean),
  jobintMaxPages: int(env.JOBINT_MAX_PAGES, 5),
  /** Sitios Computrabajo a recorrer ("computrabajo-mx,computrabajo-co"); sin definir, todos los países. */
  computrabajoSites: env.COMPUTRABAJO_SITES?.split(",").map((s) => s.trim()).filter(Boolean) ?? null,
  /** Páginas de 20 avisos por región en cada corrida. */
  computrabajoMaxPages: int(env.COMPUTRABAJO_MAX_PAGES, 1),
  /** Proxy HTTP(S) de salida para Computrabajo. Vacío: conexión directa. */
  computrabajoProxyUrl: env.COMPUTRABAJO_PROXY_URL || undefined,
  /** Proxy de salida para Empleos Públicos, que le responde 403 al servidor de producción. Sin definir, el de Computrabajo. */
  empleospublicosProxyUrl: env.EMPLEOSPUBLICOS_PROXY_URL || env.COMPUTRABAJO_PROXY_URL || undefined,
  trabajandoMaxPages: int(env.TRABAJANDO_MAX_PAGES, 20),
  /** Páginas de 120 avisos por país en Get on Board; el listado entero de un país cabe en menos. */
  getonboardMaxPages: int(env.GETONBOARD_MAX_PAGES, 10),
  /** Páginas de 50 avisos de la Bolsa Nacional de Empleo (Chile) en cada corrida; se para en la primera sin nada nuevo. */
  bneMaxPages: int(env.BNE_MAX_PAGES, 10),
  /**
   * Páginas de 30 avisos de Chiletrabajos en cada corrida. Se recorre entero el listado del día (unas 45 páginas al
   * final del día; desde ayer, unas 70, antes de las 2 de la mañana), con un tope de 200 detalles.
   */
  chiletrabajosMaxPages: int(env.CHILETRABAJOS_MAX_PAGES, 70),
  /** Páginas de 500 convocatorias de Empleos Públicos (Chile); las abiertas caben en una. */
  empleospublicosMaxPages: int(env.EMPLEOSPUBLICOS_MAX_PAGES, 3),
  /** Páginas de 20 avisos de Magneto (Colombia) en cada corrida; se para en la primera sin nada nuevo. */
  magnetoMaxPages: int(env.MAGNETO_MAX_PAGES, 25),
  /**
   * Avisos por operador (Computrabajo, Jobint, Trabajando...) cuya vigencia se revisa en cada corrida (liveness.ts):
   * primero los que están por mandarse y después los que se ofrecen en las búsquedas.
   */
  livenessPerCycle: int(env.LIVENESS_PER_CYCLE, 120),
  /** Avisos que se evalúan con el modelo por usuario en cada corrida. */
  candidatesPerUser: 8,
  /**
   * Mensajes automáticos seguidos sin respuesta después de los cuales la búsqueda queda en pausa: en vez del siguiente
   * sale el aviso de la pausa. Se reanuda cuando la persona vuelve a escribir.
   */
  maxUnanswered: 3,
  /** Días en que la corrida le pregunta a Vatio si quien quedó en pausa por no responder ya escribió. */
  resumeCheckDays: 30,
  /** Avisos que se mandan como máximo en un mensaje. */
  maxJobsPerMessage: 3,
  /** Horario en que se mandan mensajes automáticos, en la hora local del país de la persona: [desde, hasta). */
  sendHours: [8, 19] as [number, number],
  /** Días que un aviso se conserva y aparece en búsquedas. */
  jobRetentionDays: 45,
};
