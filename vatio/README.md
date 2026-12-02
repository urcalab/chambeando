# El agente en Vatio

Vatio guarda el agente; estos archivos son la fuente para crearlo o recrearlo por el MCP.

1. `create_workspace` con el slug elegido (no se puede cambiar después).
2. `update_agent` con `name` `Chamba`, `instructions.md`, `personality.md`, `links` `{"pagina": "https://holachamba.com"}`,
   `split_replies` `false` (cada respuesta sale entera, en un solo mensaje, y no partida en dos o tres) y
   `ask_for_rating` `false`;
   `update_business` con `name` `Hola Chamba`.
3. `set_secret` `CHAMBEANDO_API` (URL pública del backend) y `CHAMBEANDO_API_KEY` (el `BACKEND_API_KEY` del backend).
4. `set_backend`: base_url `$env.CHAMBEANDO_API`, headers `Authorization: Bearer $env.CHAMBEANDO_API_KEY`.
5. `set_tool` con cada archivo de `tools/`.
6. `create_whatsapp_template` (categoría utility, idioma `es`), nombre `nuevos_avisos_v2`:
   - body: `Revisé los portales y tengo {{1}} para ti: {{2}}. ¿Te muestro?`
   - ejemplos: `3 avisos nuevos`, `Practicante de diseño gráfico y 2 más`
   - botones quick_reply: `Ver avisos`, `Pausar avisos`

   El backend la usa por defecto (`VATIO_TEMPLATE` la cambia) y arma los parámetros según el nombre
   (`templateParams` en `src/notify.ts`). Reemplazó a `nuevos_avisos` (`Encontré avisos de trabajo nuevos para ti:
   {{1}}. El más cercano a lo que buscas: {{2}}. ¿Te los mando?`, con el total en `{{1}}`), porque el total suelto se
   leía como el número de un aviso; esa sigue aprobada y el backend todavía sabe llenarla.
7. Conectar el número de WhatsApp y crear la clave secreta `vsk_live_…` en la bandeja (el MCP no la crea);
   va en `VATIO_SERVER_KEY` del backend.
