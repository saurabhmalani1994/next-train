// Exercises what the wrapper provides: origin and location.
const out = document.getElementById("out");
const show = (line) => out.append(`${line}\n`);

const locate = (maximumAge) =>
  new Promise((done) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => done(`location: accurate to ${Math.round(coords.accuracy)} m`),
      ({ code, message }) => done(`location: error ${code}, ${message}`),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge },
    ),
  );

async function run(maximumAge) {
  out.textContent = "";
  show(`origin: ${location.origin}`);
  show(`permission: ${(await navigator.permissions.query({ name: "geolocation" })).state}`);
  show(await locate(maximumAge));
}
document.getElementById("refresh").addEventListener("click", () => run(0));
run(30_000);
