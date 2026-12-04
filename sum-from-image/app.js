'use strict';

const get = (id) => document.getElementById(id);
const fileInput = get('file');
const drop = get('drop');
const recognized = get('recognized');
const modeButtons = document.querySelectorAll('[data-mode]');
const selectors = [get('choose'), get('replace'), get('example')];
const supported = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/x-ms-bmp']);
const formatInteger = new Intl.NumberFormat('en-US');
const asset = (path) => new URL(path, document.baseURI).href;

let worker;
let example;
let currentURL;
let busy = false;
let mode = 'numbers';

function setStatus(message, isError = false) {
  get('status').textContent = message;
  get('status').toggleAttribute('data-error', isError);
}

function updateButtons() {
  const ready = Boolean(worker) && !busy;
  for (const button of selectors) button.disabled = !ready;
  get('example').disabled = !ready || !example;
  get('clear').disabled = busy;
  get('copy').disabled = !recognized.value.trim();
}

function updateSum() {
  const details = get('details');
  const total = get('total');
  const values = [];
  let badLine = 0;

  for (const [index, raw] of recognized.value.split(/\r?\n/).entries()) {
    const line = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
    if (!line) continue;
    const match = /^([+\-−]?)(?:(\d+)(?:\.(\d+))?|\.(\d+))$/.exec(line);
    if (!match) {
      badLine = index + 1;
      break;
    }
    const [, sign, integer = '0', afterPoint, fractionOnly] = match;
    const fraction = afterPoint || fractionOnly || '';
    const amount = BigInt(integer + fraction);
    values.push({ amount: /[-−]/.test(sign) ? -amount : amount, places: fraction.length });
  }

  details.toggleAttribute('data-error', Boolean(badLine));
  if (badLine || values.length === 0) {
    total.textContent = '—';
    details.textContent = badLine ? `Check line ${badLine}` : 'Waiting for numbers';
    return;
  }

  const places = values.reduce((highest, value) => Math.max(highest, value.places), 0);
  const units = 10n ** BigInt(places);
  const sum = values.reduce((result, value) => (
    result + value.amount * 10n ** BigInt(places - value.places)
  ), 0n);
  const absolute = sum < 0n ? -sum : sum;
  const decimal = places ? '.' + String(absolute % units).padStart(places, '0') : '';
  total.textContent = (sum < 0n ? '−' : '') + formatInteger.format(absolute / units) + decimal;
  details.textContent = values.length === 1 ? '1 number' : `${values.length} numbers`;
}

function showImage(blob, name) {
  if (currentURL) URL.revokeObjectURL(currentURL);
  currentURL = URL.createObjectURL(blob);
  get('preview').src = currentURL;
  get('filename').textContent = name;
  get('figure').hidden = false;
  get('drop-empty').hidden = true;
  get('clear').hidden = false;
  get('replace').hidden = false;
}

async function readImage(blob, name = blob.name) {
  if (!worker || busy) return;

  const typeOkay = supported.has(blob.type) ||
    (!blob.type && /\.(?:png|jpe?g|webp|bmp)$/i.test(name));
  if (!typeOkay || !blob.size) {
    setStatus('Choose a PNG, JPG, WebP or BMP image.', true);
    return;
  }

  busy = true;
  showImage(blob, name);
  recognized.value = '';
  recognized.readOnly = true;
  updateSum();
  updateButtons();
  setStatus('Reading the image…');

  try {
    await worker.setParameters({ tessedit_pageseg_mode: mode === 'numbers' ? '6' : '3' });
    const { data: { text } } = await worker.recognize(blob);
    recognized.value = text.trim();
    setStatus(recognized.value ? 'Image processed locally.' : 'No readable text found.');
  } catch (error) {
    setStatus('Could not read this image. Try a different file.', true);
    console.error(error);
  } finally {
    busy = false;
    recognized.readOnly = false;
    updateSum();
    updateButtons();
  }
}

function clearImage() {
  if (currentURL) URL.revokeObjectURL(currentURL);
  currentURL = undefined;
  get('preview').removeAttribute('src');
  get('filename').textContent = '';
  get('figure').hidden = true;
  get('drop-empty').hidden = false;
  get('clear').hidden = true;
  get('replace').hidden = true;
  recognized.value = '';
  setStatus('Ready to read an image.');
  updateSum();
  updateButtons();
  get('choose').focus();
}

for (const button of [get('choose'), get('replace')]) {
  button.addEventListener('click', () => fileInput.click());
}
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (file) void readImage(file);
});
drop.addEventListener('dragover', (event) => {
  event.preventDefault();
  drop.toggleAttribute('data-dragging', Boolean(worker) && !busy);
});
drop.addEventListener('dragleave', () => drop.removeAttribute('data-dragging'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.removeAttribute('data-dragging');
  const [file] = event.dataTransfer.files;
  if (file) void readImage(file);
});
get('example').addEventListener('click', () => {
  if (example) void readImage(example, 'Example numbers.png');
});
get('clear').addEventListener('click', clearImage);
recognized.addEventListener('input', () => {
  updateSum();
  updateButtons();
});
for (const button of modeButtons) {
  button.addEventListener('click', () => {
    mode = button.dataset.mode;
    for (const other of modeButtons) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    get('sum-card').hidden = mode !== 'numbers';
    get('text-note').hidden = mode !== 'text';
    get('guidance').textContent = mode === 'numbers'
      ? 'Use one number per line. You can correct any OCR errors above.'
      : 'Hebrew and English are supported. You can edit the text above.';
  });
}

get('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(recognized.value);
    setStatus('Text copied.');
  } catch {
    recognized.focus();
    recognized.select();
    setStatus('Text selected. Press Ctrl+C or Command+C to copy it.');
  }
});

async function loadHostedAssets() {
  const sampleDownload = fetch(asset('./examples/numbers.png'))
    .then((response) => response.ok ? response.blob() : undefined)
    .catch(() => undefined);
  const engine = await Tesseract.createWorker(['eng', 'heb'], 1, {
    workerPath: asset('./vendor/worker.min.js'),
    corePath: asset('./vendor/core'),
    langPath: asset('./vendor/lang'),
    workerBlobURL: true,
    cacheMethod: 'none',
    errorHandler: (error) => console.error(error)
  });
  return { engine, sample: await sampleDownload };
}

async function start() {
  try {
    const loadAssets = globalThis.loadImageReaderAssets || loadHostedAssets;
    const { engine, sample } = await loadAssets();
    example = sample;
    worker = engine;
    setStatus('Ready to read an image.');
    updateButtons();
  } catch (error) {
    setStatus('The OCR engine could not start. Check that the site assets are available, then reload.', true);
    console.error(error);
  }
}

void start();
