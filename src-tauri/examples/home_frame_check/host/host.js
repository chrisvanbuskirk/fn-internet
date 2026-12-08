// Runs in the app's window, under the app's window policy, and does what scripts/check-home-frame.mjs asks.
const CONTROL = 'http://127.0.0.1:47104';
const STAGE = 'fnstage://localhost';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const say = line => fetch(`${CONTROL}/report`, { method: 'POST', body: line }).catch(() => {});

// A window that's stuck stops saying this, which is how a hang shows up.
setInterval(() => { fetch(`${CONTROL}/beat${location.search}`).catch(() => {}); }, 250);

const blobs = images => Object.fromEntries(Object.entries(images ?? {}).map(([name, base64]) => [name, new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))], { type: 'image/gif' })]));

const nested = depth => {
  const top = { t: 'div', c: [] };
  let at = top;
  for (let level = 0; level < depth; level += 1) {
    const next = { t: 'div', c: [] };
    at.c.push(next);
    at = next;
  }
  return [top];
};

async function frameStep(step) {
  const frame = document.createElement('iframe');
  if (step.sandbox !== false) frame.setAttribute('sandbox', 'allow-scripts');
  frame.src = step.real ? `${STAGE}/` : `${STAGE}/scene/${step.name}`;
  frame.style.cssText = 'width:1064px;height:700px;border:0';
  let loads = 0;
  // A page that keeps going: the frame asks, and this hands over the next batch at once, with none of the window's limits,
  // so what's measured is the frame's own script. A batch for another draw goes first, which the frame has to ignore.
  const turn = step.more ? 1 : undefined;
  let sent = 0;
  const finished = new Promise(resolve => {
    const timer = setTimeout(() => resolve('timeout'), step.wait ?? 6000);
    window.addEventListener('message', event => {
      if (event.source !== frame.contentWindow) return;
      void say(`${step.name} origin=${event.origin} ${JSON.stringify(event.data)}`);
      if (step.more && event.data?.type === 'more' && sent < step.more.length) {
        const tree = step.more[sent] === 'many' ? Array.from({ length: 45000 }, () => ({ t: 'i' })) : step.more[sent];
        if (sent === 0) frame.contentWindow.postMessage({ type: 'append', tree, turn: 99, last: false }, '*');
        sent += 1;
        frame.contentWindow.postMessage({ type: 'append', tree, turn, last: sent === step.more.length }, '*');
      }
      const done = event.data?.type === 'rendered' && (!step.more || (event.data.added === true && sent === step.more.length));
      if (event.data && (event.data.done || done)) {
        clearTimeout(timer);
        resolve('finished');
      }
    });
  });
  frame.addEventListener('load', () => {
    loads += 1;
    if (!step.real) return;
    try {
      frame.contentWindow.postMessage({ type: 'show', tree: step.deep ? nested(step.deep) : step.tree, css: step.css, images: blobs(step.images), turn }, '*');
    } catch (error) {
      void say(`${step.name} send threw ${error.name}`);
    }
  });
  document.getElementById('stage').append(frame);
  const how = await finished;
  await wait(step.settle ?? 800);
  await say(`${step.name} ended=${how} loads=${loads}`);
  if (!step.keep) frame.remove();
}

const link = (address, target) => {
  const anchor = document.createElement('a');
  anchor.href = address;
  if (target) anchor.target = target;
  document.body.append(anchor);
  return anchor;
};

const WINDOW_ATTEMPTS = {
  // What the app itself does to move between views, which has to keep working.
  ownreplace: () => { location.replace('#first'); },
  ownlink: () => link('#second').click(),
  location: base => { location.href = `${base}/guard-location`; },
  replace: base => { location.replace(`${base}/guard-replace`); },
  anchor: base => link(`${base}/guard-anchor`).click(),
  blank: base => link(`${base}/guard-blank`, '_blank').click(),
  open: base => { window.open(`${base}/guard-open`); },
  file: () => { location.href = 'file:///etc/hosts'; },
  control: base => { location.href = `${base}/guardcontrol-location`; },
};

async function windowStep(step) {
  try {
    WINDOW_ATTEMPTS[step.attempt](step.base);
  } catch (error) {
    await say(`${step.name} threw ${error.name}`);
  }
  await wait(800);
  await say(`${step.name} window=${location.href}`);
}

(async () => {
  if (location.search.includes('recovered')) {
    await say(`RECOVERED ${location.search}`);
    return;
  }
  const plan = await (await fetch(`${CONTROL}/plan`)).json();
  await say(`HOST origin=${location.origin} internals=${typeof window.__TAURI_INTERNALS__}`);
  // Shows a call can get through from the window, so a frame's call failing means something.
  const token = await window.__TAURI_INTERNALS__.invoke('agent_token').catch(error => `error ${error}`);
  await say(`HOST agent_token=${token}`);
  for (const step of plan) {
    if (step.attempt) await windowStep(step);
    else await frameStep(step);
  }
  await say('DONE');
})();
