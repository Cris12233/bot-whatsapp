// Configuracion del bot. Se puede ajustar con variables de entorno
// en el panel de Botkeep sin tocar el codigo.
export const config = {
  // Nombre que se muestra en el menu
  botName: process.env.BOT_NAME || 'Nova Bot',
  // Prefijo de comandos: .ping, .menu, .play ...
  prefix: process.env.BOT_PREFIX || '.',
  // Numero del dueno con codigo de pais, solo digitos. Ej: 5215512345678
  ownerNumber: (process.env.OWNER_NUMBER || '').replace(/\D/g, ''),
  // Numero del bot con codigo de pais, solo digitos. Si se define, el bot
  // se vincula con codigo de 8 digitos en vez de QR.
  botNumber: (process.env.BOT_NUMBER || '').replace(/\D/g, ''),
  // Carpeta donde se guarda la sesion de WhatsApp (no borrar)
  sessionDir: process.env.SESSION_DIR || 'session',
};
