# Ritmo | Self-Hosted Music Player

Reproductor web para tu propia música, pensado para Raspberry Pi, Linux y
navegadores de móvil y ordenador. Esta edición se instala vacía e independiente
de otros servicios. No incluye canciones, carátulas de álbumes, listas, cuentas ni
una biblioteca de ejemplo.

## Inicio rápido con Docker

Necesitas Docker y el complemento Docker Compose. Desde un equipo con Docker:

```sh
git clone https://github.com/adrisan86/ritmo-player.git
cd ritmo-player
mkdir -p music
# Copia aquí tus archivos de audio, también pueden estar en subcarpetas.
docker compose up -d --build
```

Abre [http://localhost:3080/pi-music/](http://localhost:3080/pi-music/) en ese
equipo. Si todavía no hay música, la biblioteca estará vacía. Cuando añadas
archivos, vuelve a escanear desde la aplicación o espera al siguiente escaneo.
El audio se monta en modo solo lectura; los ajustes, carátulas añadidas y
listas locales se guardan aparte en un volumen de Docker.

## Sin Docker

Con Node.js 22 o superior, ejecuta `npm ci` y `npm start` desde el repositorio.
Busca música en `./music` por defecto. En Linux o macOS puedes cambiarla con
`MUSIC_DIR=/ruta/a/tu/musica npm start`. Instala FFmpeg si quieres las funciones
de procesamiento de audio que lo requieren. Ejecuta `npm test` para comprobar
el arranque y la reproducción con audio sintético temporal.

## Biblioteca y privacidad

- Reproduce archivos MP3, M4A, FLAC, OGG/Opus y WAV, con búsqueda, álbumes, artistas,
  listas de reproducción, controles multimedia y modo instalable en el navegador.
- La configuración recomendada escucha solo en el propio equipo. No publiques
  el puerto directamente en Internet: no hay cuentas de usuario dentro de la
  aplicación. Para usarla desde el teléfono, usa un proxy autenticado con HTTPS o
  una red privada de confianza y limita quién puede acceder al reproductor.
- La consulta de letras en línea está desactivada. Si arrancas con
  `ENABLE_ONLINE_LYRICS=true`, el servidor puede enviar nombres de canciones y
  artistas a un proveedor de letras y textos al servicio de traducción.
- La sincronización con Spotify y la importación desde YouTube no están incluidas
  en esta configuración independiente. El contenido debe aportarlo quien lo usa
  y contar con los derechos correspondientes.
- Esta publicación no aporta una licencia general de redistribución del código.
  Las dependencias conservan sus licencias respectivas.

## Probar la reproducción sin conexión

1. Abre la web en `localhost` o HTTPS y añade una canción a la carpeta de música.
2. Pulsa **Actualizar biblioteca**. En **Canciones**, abre el menú **⋯** de la pista y elige **Guardar offline**.
3. Activa **Offline** y comprueba que la canción sigue visible. Desconecta la red, recarga la web y reproduce la pista. Avanza en la canción para comprobar que la búsqueda funciona sin servidor.

El navegador guarda las descargas en ese dispositivo y puede eliminarlas si necesita espacio. Conservar los archivos originales en el servidor permite volver a descargarlos.

`npm test` comprueba las rutas de los recursos de la web, las versiones que instala el service worker y las solicitudes de audio por rangos. La prueba manual anterior también verifica la caché real del navegador.
