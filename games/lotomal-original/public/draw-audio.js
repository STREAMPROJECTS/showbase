'use strict';
// The host and the player can have the same lobby open in different tabs.
window.drawAudio = (() => {
  let ctx, jubileeBuffer, loading, playingJubilee;
  function preferences() {
    try { return JSON.parse(localStorage.getItem('settings')) || {}; }
    catch { return {}; }
  }
  function enabled(value) { return ![false, 0, '0', 'false'].includes(value); }
  function context() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    return ctx;
  }
  function unlock() {
    if (!enabled(preferences().sound)) return;
    if (!(window.AudioContext || window.webkitAudioContext)) return;
    const audio = context();
    if (audio.state !== 'running') audio.resume().catch(() => {});
    if (!loading && !jubileeBuffer) {
      loading = fetch('/lotomal/jubilee-sound.mp3').then(r => r.arrayBuffer())
        .then(bytes => audio.decodeAudioData(bytes)).then(buffer => { jubileeBuffer = buffer; })
        .catch(() => {}).finally(() => { loading = null; });
    }
    audio.onstatechange = () => {
      const button = document.getElementById('unlockDrawSound');
      if (button && audio.state === 'running') button.hidden = true;
    };
  }
  function syncSettings() {
    const prefs = preferences();
    if (!enabled(prefs.sound) || !enabled(prefs.jubilee)) {
      playingJubilee?.stop();
      playingJubilee = null;
    }
    const button = document.getElementById('unlockDrawSound');
    if (button && !enabled(prefs.sound)) button.hidden = true;
  }
  addEventListener('storage', e => { if (e.key === 'settings') syncSettings(); });
  for (const event of ['pointerdown','pointerup','keydown','click']) {
    document.addEventListener(event, () => {
      if (!ctx || ctx.state !== 'running') unlock();
    }, {capture:true, passive:true});
  }
  function strike(audio, from, to, volume, seconds) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const t = audio.currentTime;
    osc.frequency.setValueAtTime(from,t);
    osc.frequency.exponentialRampToValueAtTime(to,t+seconds);
    gain.gain.setValueAtTime(volume,t);
    gain.gain.exponentialRampToValueAtTime(.001,t+seconds);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t+seconds);
  }
  function play(lobby, number, revision) {
    const prefs = preferences();
    if (!enabled(prefs.sound)) return;
    if (!(window.AudioContext || window.webkitAudioContext)) return;
    const audio = context();
    if (audio.state !== 'running') {
      const button = document.getElementById('unlockDrawSound');
      if (button) button.hidden = false;
      return;
    }
    const draw = [lobby, number, revision].join('/');
    function emit() {
      if (audio.state !== 'running' || !enabled(preferences().sound)) return;
      try {
        if (localStorage.getItem('lotomal-last-sounded-draw') === draw) return;
        localStorage.setItem('lotomal-last-sounded-draw',draw);
      } catch { /* Playback also works when browser storage is unavailable. */ }
      if (number % 5 === 0 && enabled(prefs.jubilee) && jubileeBuffer) {
        const source = audio.createBufferSource();
        source.buffer = jubileeBuffer;
        source.connect(audio.destination);
        playingJubilee?.stop();
        playingJubilee = source;
        source.onended = () => { if (playingJubilee === source) playingJubilee = null; };
        source.start();
      } else {
        strike(audio,300,80,.5,.35);
        strike(audio,600,300,.2,.2);
      }
    }
    if (navigator.locks) navigator.locks.request('lotomal-draw-sound',emit).catch(emit);
    else emit();
  }
  return {context,unlock,play,syncSettings};
})();
