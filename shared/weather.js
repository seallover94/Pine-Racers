// Weather for a race. It changes how the cars handle (grip) and what you can
// see (fog, darkness). Shared by the referee, the AI and the browser.

export const WEATHER = {
  clear: { name: 'Clear',     grip: 1,    desc: 'Dry roads and a clear view.' },
  rain:  { name: 'Rain',      grip: 0.8,  desc: 'Wet roads: 20% less grip, longer braking and wider drifts.' },
  snow:  { name: 'Snowstorm', grip: 0.7,  desc: 'Slippery roads and blowing snow. Much less grip and a short view.' },
  fog:   { name: 'Fog',       grip: 0.95, desc: 'Thick fog: you can only see about 70 m ahead. Learn the track!' },
  night: { name: 'Night',     grip: 1,    desc: 'Racing in the dark by headlight and moonlight.' },
};
export const WEATHER_IDS = Object.keys(WEATHER);
const known = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(WEATHER, id);

// 'random' (or anything unknown) picks one; clear comes up a little more often
export function pickWeather(id, rnd = Math.random) {
  if (known(id)) return id;
  const bag = ['clear', 'clear', 'rain', 'snow', 'fog', 'night'];
  return bag[Math.floor(rnd() * bag.length)];
}

export function weatherGrip(id) {
  return (known(id) ? WEATHER[id] : WEATHER.clear).grip;
}
