// i18n.js: English and Spanish. The English text is the key, so a missing line falls back to English.
const ES = {
  'Loading': 'Cargando', 'Language': 'Idioma',
  'Map of the junction with moving traffic. Drag to move, scroll or pinch to zoom, tap a road to change it.': 'Mapa del cruce con tráfico en movimiento. Arrastra para moverte, usa la rueda o pellizca para ampliar y toca una vía para modificarla.',
  'Zoom in': 'Acercar', 'Zoom out': 'Alejar', 'Show the whole junction': 'Ver el cruce entero',
  'Build the junction here': 'Generar el cruce aquí', 'Zoom in to build a junction': 'Acerca el mapa para generar un cruce',
  'Roads ©': 'Vías ©', 'contributors': 'y sus colaboradores', ', map': ', mapa',
  'Find a junction': 'Busca un cruce', 'Town and road, or a map link': 'Ciudad y calle, o un enlace', 'Find': 'Buscar', 'Examples': 'Ejemplos',
  'Paste a Google Maps link, or move the map and build what you see.': 'Pega un enlace de Google Maps, o mueve el mapa y genera lo que ves.',
  'Leeds city centre': 'Centro de Leeds', 'Freeway interchange, Arizona': 'Enlace de autopista, Arizona', 'A56 crossroads, Sale': 'Cruce de la A56, Sale',
  'seconds lost per vehicle': 'segundos perdidos por vehículo', 'Vehicles an hour': 'Vehículos por hora', 'Average speed': 'Velocidad media', 'Standing still': 'Parados',
  'Pause': 'Pausa', 'Play': 'Seguir', 'Playback speed': 'Velocidad de reproducción',
  'Traffic': 'Tráfico', 'Traffic presets': 'Niveles de tráfico', 'Night': 'Noche', 'Midday': 'Mediodía', 'Rush hour': 'Hora punta',
  'about {n} vehicles an hour': 'unos {n} vehículos por hora',
  'Traffic lights': 'Semáforos', 'Adaptive': 'Adaptativos', 'Fixed': 'Fijos', 'Off': 'Apagados', 'Full cycle': 'Ciclo completo', '{n} seconds': '{n} segundos',
  'Colour roads where traffic is slow': 'Colorear las vías con tráfico lento',
  'Where time is lost': 'Dónde se pierde el tiempo', 'Measuring. This fills in after a few seconds.': 'Midiendo. Aparecerá en unos segundos.',
  'You have changed this junction.': 'Has modificado este cruce.', 'Put it back as it is': 'Dejarlo como estaba',
  'Test fixes': 'Probar mejoras', 'Test again': 'Volver a probar', 'Stop ({n} of {m})': 'Detener ({n} de {m})',
  'Runs each change through the same five sets of traffic. Only differences bigger than chance count as better or worse.': 'Somete cada cambio a las mismas cinco muestras de tráfico. Solo se cuenta como mejor o peor lo que no puede deberse al azar.',
  'The tests could not run in this browser.': 'Las pruebas no han podido ejecutarse en este navegador.',
  'As it is now': 'Tal como está', '{n} vehicles an hour get through, averaged over 8 minutes': 'Pasan {n} vehículos por hora, de media en 8 minutos',
  'no real change': 'sin cambio real', '{n}% less delay': '{n} % menos de demora', '{n}% more delay': '{n} % más de demora', 'Far more delay': 'Mucha más demora', 'Apply it': 'Aplicar',
  'Write this up with Claude': 'Redactar un resumen con Claude', 'Anthropic API key': 'Clave de API de Anthropic',
  'Sent only to Anthropic, straight from this page, and never saved.': 'Se envía solo a Anthropic, directamente desde esta página, y nunca se guarda.',
  'Write the summary': 'Escribir el resumen', 'Paste your API key first.': 'Pega primero tu clave de API.', 'Writing…': 'Escribiendo…',
  'That API key was not accepted.': 'La clave de API no es válida.', 'Claude did not answer. Try again.': 'Claude no ha respondido. Inténtalo de nuevo.', 'Could not reach Claude from this page.': 'No se ha podido conectar con Claude desde esta página.',
  'Copy link': 'Copiar enlace', 'Link copied': 'Enlace copiado', 'Copy the address bar': 'Copia la dirección', 'Download data': 'Descargar datos',
  'Traffic volumes are estimates based on road type. Tap a road where traffic enters to type in a real count.': 'Los volúmenes de tráfico son estimaciones según el tipo de vía. Toca una vía por donde entra el tráfico para introducir un aforo real.',
  'Interchange': 'Enlace', 'Junction': 'Cruce', 'Roundabout': 'Rotonda', 'Unnamed junction': 'Cruce sin nombre',
  'Building the lanes': 'Generando los carriles', 'Downloading the roads': 'Descargando las vías', 'Finding the place': 'Buscando el lugar',
  '1 junction found here.': 'Se ha encontrado 1 cruce aquí.', '{n} junctions found here. The blue dots on the map build the others.': 'Se han encontrado {n} cruces aquí. Los puntos azules del mapa generan los demás.',
  'Close': 'Cerrar', 'Lanes this way': 'Carriles en este sentido', 'One lane fewer': 'Un carril menos', 'One more lane': 'Un carril más',
  'Speed limit': 'Límite de velocidad', 'Lower the limit': 'Bajar el límite', 'Raise the limit': 'Subir el límite', 'Vehicles an hour in': 'Vehículos por hora que entran',
  'Close road': 'Cerrar la vía', 'Undo changes': 'Deshacer cambios', 'Empty at the moment': 'Vacía en este momento',
  '1 vehicle on it now, averaging {v} km/h': '1 vehículo ahora mismo, a {v} km/h de media', '{n} vehicles on it now, averaging {v} km/h': '{n} vehículos ahora mismo, a {v} km/h de media',
  // roads
  '{a} eastbound': '{a} hacia el este', '{a} south-eastbound': '{a} hacia el sureste', '{a} southbound': '{a} hacia el sur', '{a} south-westbound': '{a} hacia el suroeste',
  '{a} westbound': '{a} hacia el oeste', '{a} north-westbound': '{a} hacia el noroeste', '{a} northbound': '{a} hacia el norte', '{a} north-eastbound': '{a} hacia el noreste',
  '{a} to {b} link': 'Ramal de {a} a {b}', '{a} slip road': 'Ramal de {a}', 'Slip road': 'Ramal', 'Side road': 'Calle lateral',
  ', {d} m from the middle': ', a {d} m del centro', ', at the middle': ', en el centro',
  // changes to test
  'Make the signals adapt to queues': 'Semáforos que se adapten a las colas', 'Make all signals adapt to queues': 'Que todos los semáforos se adapten a las colas',
  'Fixed {c} s signal cycle': 'Ciclo fijo de semáforos de {c} s', 'Add adaptive traffic lights': 'Añadir semáforos adaptativos',
  'Extra lane on {r}': 'Un carril más: {r}', 'Extra lane on the {r}': 'Un carril más: {r}',
  ', and the stretch before it': ', y el tramo anterior',
  'Twice the merging length': 'El doble de longitud para incorporarse', 'Lower the fast roads to 80 km/h': 'Bajar las vías rápidas a 80 km/h', '10% less traffic': '10 % menos de tráfico',
  // problems
  'This preview cannot reach the live map, so search is off here. The four examples below all work.': 'Esta vista previa no puede conectar con el mapa, así que la búsqueda está desactivada. Los cuatro ejemplos funcionan.',
  'No through roads here. Move to a bigger junction and try again.': 'Aquí no hay vías de paso. Ve a un cruce más grande e inténtalo de nuevo.',
  'No junctions of any size here. Try a busier road nearby.': 'Aquí no hay cruces relevantes. Prueba con una vía cercana más transitada.',
  'That example did not load. Check your connection and try again.': 'El ejemplo no se ha cargado. Comprueba la conexión e inténtalo de nuevo.',
  'That link has no coordinates in it. Open it, then copy the full address from the browser bar.': 'Ese enlace no contiene coordenadas. Ábrelo y copia la dirección completa de la barra del navegador.',
  'Could not reach the place search. Check your connection and try again.': 'No se ha podido conectar con el buscador de lugares. Comprueba la conexión e inténtalo de nuevo.',
  'The place search is busy. Try again in a moment.': 'El buscador de lugares está saturado. Inténtalo de nuevo en un momento.',
  'Nothing found for "{q}". Try a street and town, or paste a Google Maps link.': 'No hay resultados para «{q}». Prueba con una calle y una ciudad, o pega un enlace de Google Maps.',
  'The free road-data service did not answer ({why}). It gets busy; wait a minute and try again.': 'El servicio gratuito de datos viales no ha respondido ({why}). A veces se satura: espera un minuto e inténtalo de nuevo.',
  'timed out': 'tiempo agotado', 'no connection': 'sin conexión', 'empty reply': 'respuesta vacía',
};

const KEY = 'intersectsim-lang';
const pickFirst = () => {
  if (typeof document === 'undefined') return 'en';
  const asked = new URLSearchParams(location.search).get('lang'); if (asked === 'es' || asked === 'en') return asked;
  try { const s = localStorage.getItem(KEY); if (s === 'es' || s === 'en') return s; } catch { /* storage blocked */ }
  // people who browse in Catalan, Galician or Basque will usually prefer Spanish to English
  for (const l of navigator.languages || [navigator.language || 'en']) { if (/^(es|ca|gl|eu)\b/i.test(l)) return 'es'; if (/^en\b/i.test(l)) return 'en'; }
  return 'en';
};
export let lang = pickFirst();
export function setLang(l) { lang = l; try { localStorage.setItem(KEY, l); } catch { /* fine, it lasts for this visit */ } }
export const missing = new Set();
export function t(k, v = {}) {
  let s = k; if (lang === 'es') { if (k in ES) s = ES[k]; else missing.add(k); }
  return s.replace(/\{(\w+)\}/g, (m, n) => n in v ? v[n] : m);
}
const loc = () => lang === 'es' ? 'es-ES' : 'en-GB';
export const whole = n => Math.round(n).toLocaleString(loc());
export const one = n => n.toLocaleString(loc(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
// an error that can be shown again in the other language
export function fail(k, v) { const e = new Error(t(k, v)); e.say = () => t(k, v && v.why ? { ...v, why: t(v.why) } : v); return e; }
// fixed text in the page: data-t for text, data-t-label for aria-label, data-t-hint for placeholder
export function paintPage(root = document) {
  document.documentElement.lang = lang;
  for (const e of root.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const e of root.querySelectorAll('[data-t-label]')) e.setAttribute('aria-label', t(e.dataset.tLabel));
  for (const e of root.querySelectorAll('[data-t-hint]')) e.placeholder = t(e.dataset.tHint);
}
