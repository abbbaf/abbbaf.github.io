'use strict';

const status = document.querySelector('#status');
const total = document.querySelector('#total');
const numbers = document.querySelector('#numbers');
const formatInteger = new Intl.NumberFormat('en-US');

let worker;
let pendingImage;
let busy = false;

function setStatus(message, error = false) {
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

function clearResult() {
  total.textContent = '—';
  numbers.textContent = '';
  numbers.hidden = true;
}



function updateSum(text) {
  const values = [];
  const lines = text.trim().split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    const value = line.trim();
    if (!value) continue;

    const match = /^([+\-−]?)(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?|\.(\d+))$/.exec(value);

    if (!match) {
      setStatus(`Line ${index + 1} is unclear. Try a tighter screenshot.`, true);
      return;
    }

    const [, sign, integer = '0', afterPoint, fractionOnly] = match;
    const fraction = afterPoint || fractionOnly || '';

    const amount = BigInt(integer.replace(/,/g, '') + fraction);

    values.push({
      amount: /[-−]/.test(sign) ? -amount : amount,
      places: fraction.length
    });
  }

  if (values.length === 0) {
    setStatus('No numbers found.', true);
    return;
  }

  const maxPlaces = Math.max(...values.map(v => v.places));

  const amount = values.reduce((sum, v) => {
    return sum + v.amount * (10n ** BigInt(maxPlaces - v.places));
  }, 0n);

  const divisor = 10n ** BigInt(maxPlaces);
  const negative = amount < 0n;
  const absolute = negative ? - amount : amount;

  const whole = (absolute / divisor).toLocaleString('en-US');

  const fraction = maxPlaces > 0
    ? '.' + (absolute % divisor).toString().padStart(maxPlaces, '0')
    : '';

  const result = `${negative ? '-' : ''}${whole}${fraction}`;

  setStatus(`Tota: ${result}`, false);
  return result;
}


  // Find the maximum number of decimal places
  const maxPlaces = Math.max(0, ...values.map(v => v.places));

  // Convert all values to the same decimal precision
  const total = values.reduce((sum, v) => {
    return sum + v.amount * (10n ** BigInt(maxPlaces - v.places));
  }, 0n);

  // Format the result
  const divisor = 10n ** BigInt(maxPlaces);
  const negative = total < 0n;
  const absolute = negative ? -total : total;

  const whole = (absolute / divisor).toLocaleString('en-US');
  const fraction = maxPlaces > 0
    ? '.' + (absolute % divisor).toString().padStart(maxPlaces, '0')
    : '';

  const result = `${negative ? '-' : ''}${whole}${fraction}`;

  setStatus(`Total: ${result}`, false);
  return result;
}


  if (!values.length) {
    setStatus('No numbers found. Try a clearer screenshot.', true);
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
  numbers.textContent = values.map((value) => value.text).join(' · ');
  numbers.hidden = false;
  setStatus(values.length === 1 ? '1 number read' : `${values.length} numbers read`);
}

function splitInkFromBackground(histogram, count, luminance) {
  let dark = 0;
  let darkLuminance = 0;
  let bestScore = -1;
  let first = 0;
  let last = 0;
  for (let level = 0; level < 255; level++) {
    dark += histogram[level];
    darkLuminance += level * histogram[level];
    const light = count - dark;
    if (!dark || !light) continue;
    const gap = (luminance - darkLuminance) / light - darkLuminance / dark;
    const score = dark * light * gap * gap;
    if (score > bestScore) {
      bestScore = score;
      first = last = level;
    } else if (score === bestScore) {
      last = level;
    }
  }
  const threshold = (first + last) >> 1;
  const darkPixels = histogram.subarray(0, threshold + 1)
    .reduce((sum, pixels) => sum + pixels, 0);
  return { threshold, darkInk: darkPixels <= count / 2 };
}

async function highContrastImage(image) {
  const bitmap = await createImageBitmap(image);
  const border = 12;
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width + 2 * border;
  canvas.height = bitmap.height + 2 * border;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, border, border);
  const frame = context.getImageData(border, border, bitmap.width, bitmap.height);
  bitmap.close();

  // Remove pale row shading before OCR so short minus signs stand out.
  const { data } = frame;
  const histogram = new Uint32Array(256);
  let luminance = 0;
  for (let i = 0; i < data.length; i += 4) {
    const gray = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
    data[i] = gray;
    histogram[gray]++;
    luminance += gray;
  }
  const { threshold, darkInk } = splitInkFromBackground(histogram, data.length / 4, luminance);
  for (let i = 0; i < data.length; i += 4) {
    const ink = (data[i] <= threshold) === darkInk;
    data[i] = data[i + 1] = data[i + 2] = ink ? 0 : 255;
  }
  context.putImageData(frame, border, border);
  return canvas;
}

async function readPendingImage() {
  if (!worker || busy || !pendingImage) return;
  busy = true;
  const image = pendingImage;
  pendingImage = undefined;
  clearResult();
  setStatus('Reading screenshot…');
  try {
    const prepared = await highContrastImage(image);
    const { data: { text } } = await worker.recognize(prepared);
    if (!pendingImage) updateSum(text);
  } catch (error) {
    if (!pendingImage) setStatus('Could not read the screenshot. Try pasting it again.', true);
    console.error(error);
  } finally {
    busy = false;
    void readPendingImage();
  }
}

document.addEventListener('paste', (event) => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const item = [...clipboard.items].find((entry) => (
    entry.kind === 'file' && entry.type.startsWith('image/')
  ));
  const image = (item && item.getAsFile()) || [...clipboard.files].find((file) => file.type.startsWith('image/'));
  if (!image || !image.size) {
    if (!busy) setStatus('Copy a screenshot, then paste it here.', true);
    return;
  }
  event.preventDefault();
  pendingImage = image;
  if (!worker) setStatus('Screenshot received. Loading OCR…');
  void readPendingImage();
});

async function loadHostedWorker() {
  const path = (file) => new URL(file, document.baseURI).href;
  return Tesseract.createWorker('eng', 1, {
    workerPath: path('./vendor/worker.min.js'),
    corePath: path('./vendor/core'),
    langPath: path('./vendor/lang'),
    workerBlobURL: true,
    cacheMethod: 'none',
    errorHandler: (error) => console.error(error)
  });
}

async function start() {
  try {
    const loadWorker = globalThis.loadImageReaderWorker || loadHostedWorker;
    const engine = await loadWorker();
    await engine.setParameters({ tessedit_pageseg_mode: '6' });
    worker = engine;
    setStatus('Ready to paste');
    void readPendingImage();
  } catch (error) {
    setStatus('Could not start OCR. Reload the page and try again.', true);
    console.error(error);
  }
}

void start();
