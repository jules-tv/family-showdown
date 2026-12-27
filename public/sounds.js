// Every sound is made in the browser, so there are no audio files to load.
const Sound = (() => {
  let ctx, master, live = [];
  const ready = () => {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const limit = ctx.createDynamicsCompressor();
      master = ctx.createGain();
      master.connect(limit).connect(ctx.destination);
    }
    if (ctx.state !== 'running') ctx.resume();
    return ctx;
  };
  const keep = n => { live.push(n); n.onended = () => { live = live.filter(x => x !== n); }; };
  function note(freq, at, len, { type = 'triangle', vol = .3, to } = {}) {
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + len);
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + .012);
    g.gain.exponentialRampToValueAtTime(.0001, t + len);
    o.connect(g).connect(master); o.start(t); o.stop(t + len + .05); keep(o);
  }
  function noise(at, len, { vol = .3, freq = 1800, q = .7, type = 'bandpass' } = {}) {
    const t = ctx.currentTime + at, b = ctx.createBuffer(1, ctx.sampleRate * len, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = b; f.type = type; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + len);
    s.connect(f).connect(g).connect(master); s.start(t); keep(s);
  }
  const claps = (secs, vol) => { for (let i = 0; i < secs * 55; i++) { const at = Math.random() * secs; noise(at, .05, { vol: vol * (1 - at / secs * .8), freq: 1000 + Math.random() * 1600, q: 1.2 }); } };
  const jingle = at => { for (let k = 0; k < 4; k++) noise(at + k * .035, .09, { vol: .16, freq: 6500 + k * 500, q: 5 }); };

  const sounds = {
    ding() { note(1318, 0, .9, { type: 'sine', vol: .5 }); note(2637, 0, .5, { type: 'sine', vol: .2 }); note(1976, .1, 1, { type: 'sine', vol: .35 }); },
    top() { [784, 988, 1175, 1568].forEach((f, i) => note(f, i * .08, .8, { type: 'sine', vol: .4 })); jingle(.3); },
    wrong() { [110, 116, 220].forEach(f => note(f, 0, .85, { type: 'sawtooth', vol: .32 })); },
    buzz0() { note(330, 0, .16, { type: 'square', vol: .3 }); note(330, .18, .4, { type: 'square', vol: .3 }); },
    buzz1() { note(523, 0, .16, { type: 'square', vol: .3 }); note(659, .18, .4, { type: 'square', vol: .3 }); },
    ready() { note(440, 0, .12, { vol: .3 }); note(660, .12, .25, { vol: .3 }); },
    applause() { claps(3.2, .55); },
    drumroll() { for (let i = 0; i < 46; i++) noise(i * .045, .07, { vol: .12 + i * .008, freq: 260, q: .9 }); noise(2.1, 1.1, { vol: .5, freq: 5000, type: 'highpass' }); note(70, 2.1, .5, { type: 'sine', vol: .7 }); },
    fanfare() { [[523, 0, .15], [523, .16, .15], [523, .32, .15], [784, .48, .55], [659, 1.05, .2], [784, 1.27, 1.1]].forEach(([f, a, l]) => { note(f, a, l, { type: 'sawtooth', vol: .2 }); note(f * 1.26, a, l, { vol: .2 }); note(f / 2, a, l, { vol: .25 }); }); claps(3.4, .45); },
    trombone() { [[311, 0, .35], [294, .38, .35], [277, .76, .35]].forEach(([f, a, l]) => note(f, a, l, { type: 'sawtooth', vol: .25 })); note(262, 1.14, 1.2, { type: 'sawtooth', vol: .28, to: 215 }); },
    sleigh() { for (let i = 0; i < 12; i++) jingle(i * .2); },
    boing() { note(160, 0, .5, { type: 'sine', vol: .6, to: 620 }); note(620, .25, .35, { type: 'sine', vol: .3, to: 240 }); },
    ohno() { note(620, 0, .9, { type: 'triangle', vol: .45, to: 130 }); },
    tick() { for (let i = 0; i < 10; i++) note(i % 2 ? 700 : 950, i * .5, .06, { type: 'square', vol: .22 }); note(180, 5, .7, { type: 'sawtooth', vol: .35 }); },
    tock() { note(900, 0, .05, { type: 'square', vol: .16 }); },
    blip() { note(520, 0, .1, { vol: .3 }); note(780, .1, .16, { vol: .3 }); },
    timeUp() { [0, .22, .44].forEach(at => note(240, at, .18, { type: 'sawtooth', vol: .35 })); },
    duplicate() { [0, .25].forEach(at => { note(150, at, .2, { type: 'square', vol: .35 }); note(158, at, .2, { type: 'square', vol: .3 }); }); },
    // An original little opening tune.
    theme() {
      const lead = [392, 523, 659, 523, 587, 698, 587, 0, 440, 587, 698, 587, 659, 784, 1046, 1046];
      const bass = [131, 131, 147, 147, 175, 147, 196, 196];
      for (let r = 0; r < 2; r++) {
        const s = r * 3.52;
        lead.forEach((f, i) => f && note(f, s + i * .22, .3, { type: 'square', vol: .13 }));
        bass.forEach((f, i) => { note(f, s + i * .44, .36, { vol: .38 }); noise(s + i * .44 + .22, .06, { vol: .2, freq: 4000 }); });
      }
      [523, 659, 784, 1046].forEach(f => note(f, 7.04, 1.4, { type: 'sawtooth', vol: .12 }));
    },
  };
  return {
    unlock: ready,
    isOn: () => !!ctx && ctx.state === 'running',
    play(name) { if (!sounds[name]) return; ready(); sounds[name](); },
    stop() { live.forEach(n => { try { n.stop(); } catch { /* already done */ } }); live = []; },
    volume(v) { ready(); master.gain.value = v; },
  };
})();
