// Recuento anónimo de eventos: solo un +1 por nombre. Nunca se envía nada del archivo.
// Solo cuenta en la web publicada y respeta Do Not Track y Global Privacy Control.
const HOST = 'chiuxgamer.github.io';
const params = new URLSearchParams(location.search);
const namespace = params.has('selftest') ? 'fontmarker-selftest' : 'fontmarker-p1';
export const counting = location.hostname === HOST
  && !params.has('nocount')
  && (!navigator.webdriver || params.has('selftest')) // navegadores automatizados fuera
  && navigator.doNotTrack !== '1' && !navigator.globalPrivacyControl;
const sent = new Set();

export function count(event) {
  if (!counting || sent.has(event)) return;
  sent.add(event); // una vez por evento y por visita
  fetch(`https://abacus.jasoncameron.dev/hit/${namespace}/${event}`, { referrerPolicy: 'no-referrer', credentials: 'omit', keepalive: true })
    .catch(() => {});
}

// «active»: la visita movió el ratón, tocó, tecleó o desplazó la página. Separa personas de cargas automáticas.
export function watchActivity() {
  const types = ['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel'];
  const seen = e => {
    if (!e.isTrusted) return;
    count('active');
    for (const t of types) removeEventListener(t, seen);
  };
  for (const t of types) addEventListener(t, seen, { passive: true });
}
