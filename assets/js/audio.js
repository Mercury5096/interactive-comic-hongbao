/**
 * 商業版互動漫畫音效管理器 (v2-commercial 階段二)
 * - BGM 跨頁無縫延續（同一首歌不重播、不同歌平滑淡出淡入切換）
 * - 自動處理瀏覽器首次互動解鎖播放
 * - 支援靜音切換與音量記憶 (localStorage)
 */
(function (global) {
  const STORAGE_MUTED = 'comic_v2_audio_muted';
  const STORAGE_VOLUME = 'comic_v2_audio_volume';

  class AudioManager {
    constructor() {
      this.bgmAudio = null;
      this.currentBgmSrc = null;
      this.fadeTimer = null;
      this.pendingUnlock = false;
      this.activeSfx = new Set();

      const savedVol = parseFloat(localStorage.getItem(STORAGE_VOLUME));
      this.volume = Number.isFinite(savedVol) ? Math.min(1, Math.max(0, savedVol)) : 0.6;
      this.muted = localStorage.getItem(STORAGE_MUTED) === 'true';

      this._onUnlock = this._onUnlock.bind(this);
    }

    getEffectiveVolume() {
      return this.muted ? 0 : this.volume;
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      localStorage.setItem(STORAGE_MUTED, String(this.muted));
      if (this.bgmAudio) {
        this.bgmAudio.volume = this.getEffectiveVolume();
        if (!this.muted && this.bgmAudio.paused && this.currentBgmSrc) {
          this.bgmAudio.play().catch(() => this._armUnlock());
        }
      }
      this.activeSfx.forEach(a => {
        a.muted = this.muted;
      });
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    setVolume(vol) {
      const clamped = Math.min(1, Math.max(0, Number(vol)));
      if (!Number.isFinite(clamped)) return;
      this.volume = clamped;
      localStorage.setItem(STORAGE_VOLUME, String(this.volume));
      if (this.volume > 0 && this.muted) {
        this.muted = false;
        localStorage.setItem(STORAGE_MUTED, 'false');
      }
      if (this.bgmAudio) {
        this.bgmAudio.volume = this.getEffectiveVolume();
      }
    }

    /**
     * 跨頁切換 BGM：
     * - 若與目前正在播放的曲目相同，完全不中斷、直接延續
     * - 若為 'none' 或空值，平滑淡出停止
     * - 若為新曲目，淡出舊曲後無縫淡入新曲
     */
    playBgm(src, { fadeMs = 450 } = {}) {
      const normalized = (!src || src === 'none') ? null : src;

      // 同一首歌且已在播放（或待解鎖），直接延續不中斷
      if (normalized && normalized === this.currentBgmSrc && this.bgmAudio) {
        this.bgmAudio.volume = this.getEffectiveVolume();
        if (this.bgmAudio.paused && !this.muted) {
          this.bgmAudio.play().catch(() => this._armUnlock());
        }
        return;
      }

      this._clearFade();

      if (!normalized) {
        this.fadeOutBgm(fadeMs);
        return;
      }

      const startNext = () => {
        this._stopImmediate();
        const audio = new Audio(normalized);
        audio.loop = true;
        audio.volume = fadeMs > 0 ? 0 : this.getEffectiveVolume();
        this.bgmAudio = audio;
        this.currentBgmSrc = normalized;

        audio.play().then(() => {
          if (fadeMs > 0) this._fadeTo(audio, this.getEffectiveVolume(), fadeMs);
        }).catch(() => {
          // 瀏覽器阻擋自動播放時，等待首次互動解鎖
          audio.volume = this.getEffectiveVolume();
          this._armUnlock();
        });
      };

      if (this.bgmAudio && !this.bgmAudio.paused && fadeMs > 0) {
        this._fadeTo(this.bgmAudio, 0, Math.min(350, fadeMs), startNext);
      } else {
        startNext();
      }
    }

    fadeOutBgm(duration = 1000) {
      this._clearFade();
      if (!this.bgmAudio) {
        this.currentBgmSrc = null;
        return;
      }
      const target = this.bgmAudio;
      this._fadeTo(target, 0, duration, () => {
        target.pause();
        target.currentTime = 0;
        if (this.bgmAudio === target) {
          this.bgmAudio = null;
          this.currentBgmSrc = null;
        }
      });
    }

    playSfx(src) {
      if (!src || src === 'none') return;
      const audio = new Audio(src);
      audio.volume = this.getEffectiveVolume();
      audio.muted = this.muted;
      this.activeSfx.add(audio);
      const cleanup = () => this.activeSfx.delete(audio);
      audio.addEventListener('ended', cleanup, { once: true });
      audio.addEventListener('error', cleanup, { once: true });
      audio.play().catch(() => cleanup());
    }

    stopAllSfx() {
      this.activeSfx.forEach(a => {
        try {
          a.pause();
          a.currentTime = 0;
        } catch (_) {}
      });
      this.activeSfx.clear();
    }

    _stopImmediate() {
      this._clearFade();
      if (this.bgmAudio) {
        try {
          this.bgmAudio.pause();
          this.bgmAudio.currentTime = 0;
        } catch (_) {}
      }
      this.bgmAudio = null;
      this.currentBgmSrc = null;
    }

    _clearFade() {
      if (this.fadeTimer) {
        clearInterval(this.fadeTimer);
        this.fadeTimer = null;
      }
    }

    _fadeTo(audio, targetVol, duration, onDone) {
      this._clearFade();
      const stepTime = 40;
      const steps = Math.max(1, Math.round(duration / stepTime));
      const startVol = audio.volume;
      const delta = (targetVol - startVol) / steps;
      let count = 0;

      this.fadeTimer = setInterval(() => {
        count += 1;
        if (count >= steps) {
          audio.volume = Math.min(1, Math.max(0, targetVol));
          this._clearFade();
          if (onDone) onDone();
        } else {
          audio.volume = Math.min(1, Math.max(0, startVol + delta * count));
        }
      }, stepTime);
    }

    _armUnlock() {
      if (this.pendingUnlock) return;
      this.pendingUnlock = true;
      document.addEventListener('pointerdown', this._onUnlock, { once: true });
      document.addEventListener('keydown', this._onUnlock, { once: true });
    }

    _onUnlock() {
      this.pendingUnlock = false;
      document.removeEventListener('pointerdown', this._onUnlock);
      document.removeEventListener('keydown', this._onUnlock);
      if (this.bgmAudio && this.bgmAudio.paused && !this.muted) {
        this.bgmAudio.volume = this.getEffectiveVolume();
        this.bgmAudio.play().catch(() => {});
      }
    }
  }

  global.ComicAudioManager = AudioManager;
})(window);
