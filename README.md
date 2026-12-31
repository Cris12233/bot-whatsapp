# Bot de WhatsApp — Fase 1

Bot de entretenimiento en Node.js con Baileys. Esta fase incluye la
conexion a WhatsApp por QR y los comandos `.ping` y `.menu`.
La musica en MP3 (`.play`) llega en la fase 2.

## Requisitos

- Node.js 18 o superior.
- Un numero de WhatsApp dedicado para el bot (no el personal:
  WhatsApp puede banear numeros que usan clientes no oficiales).

## Correr en local

```sh
npm install
npm start
```

Hay dos formas de vincular el numero del bot:

- **Codigo de 8 digitos (recomendado si no puedes leer el QR):** define
  la variable de entorno `BOT_NUMBER` con el numero del bot (codigo de
  pais + numero, solo digitos, ej. `5215512345678`). Al arrancar, la
  consola imprime el codigo. En el telefono del bot: WhatsApp >
  Dispositivos vinculados > Vincular un dispositivo > Vincular con
  numero de telefono, y metes el codigo.
- **QR:** sin `BOT_NUMBER`, al arrancar aparece un QR en la terminal.
  Escanealo con el telefono del numero del bot: WhatsApp > Ajustes >
  Dispositivos vinculados > Vincular un dispositivo.

La sesion queda guardada en la carpeta `session/` y no hay que vincular
de nuevo mientras no la borres.

## Subir a Botkeep

1. En el panel de Botkeep: **Create a server** y elige subir por ZIP
   (o conectar el repo de GitHub).
2. Sube el ZIP de este proyecto (sin `node_modules` ni `session`).
3. Comando de arranque: `npm install && npm start`
   (si el panel ya instala dependencias, basta `npm start`).
4. Abre la consola/logs del servidor: ahi aparece el QR para vincular.
5. Escanea el QR y manda `.ping` al numero del bot para probar.

Recursos sugeridos en Botkeep para esta fase: 512 MB de RAM sobran.
Cuando llegue el worker de audio se ajusta el reparto.

## Variables de entorno (opcionales)

- `BOT_NAME` — nombre mostrado en el menu.
- `BOT_PREFIX` — prefijo de comandos (por defecto `.`).
- `OWNER_NUMBER` — numero del dueno con codigo de pais, solo digitos.
- `BOT_NUMBER` — numero del bot con codigo de pais, solo digitos.
  Activa la vinculacion con codigo de 8 digitos en vez de QR.
- `SESSION_DIR` — carpeta de la sesion (por defecto `session`).

## Estructura

```
src/
  index.js     Conexion a WhatsApp y despacho de comandos
  commands.js  Comandos (.ping, .menu)
  config.js    Configuracion
session/       Sesion de WhatsApp (se crea sola, no compartir)
```

## Notas

- Si WhatsApp cierra la sesion, borra `session/` y escanea el QR otra vez.
- No subas la carpeta `session/` a GitHub ni la compartas: es el acceso
  completo a la cuenta del bot.
