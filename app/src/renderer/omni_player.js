// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

/**
 * Omni Player — Native HTML5 Streaming & Torrent Player Controller
 * Handles stream source loading, WebVTT subtitle track lifecycle,
 * hardware acceleration probing, and fallback to external player (IINA / VLC).
 */

let currentStreamUrl = '';

function probeHardwareAccelerationAndCodecs() {
  const probeVideo = document.createElement('video');
  const probes = {
    h264: probeVideo.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
    hevc: probeVideo.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'),
    vp9: probeVideo.canPlayType('video/webm; codecs="vp9"'),
    av1: probeVideo.canPlayType('video/mp4; codecs="av01.0.05M.08"'),
  };
  return probes;
}

function detachSubtitleTracks(videoEl) {
  if (!videoEl) return;
  const existingTracks = videoEl.querySelectorAll('track');
  existingTracks.forEach((track) => {
    try {
      track.src = '';
    } catch (_) {}
    track.remove();
  });
}

function isAllowedLocalSubtitleUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl, window.location.href);
    if (parsed.protocol === 'omni:' || parsed.protocol === 'blob:') {
      return true;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const host = (parsed.hostname || '').toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    }
    return false;
  } catch (_e) {
    return false;
  }
}

function loadSubtitleTrack(videoEl, subtitlesUrl) {
  detachSubtitleTracks(videoEl);
  if (
    !subtitlesUrl ||
    !isAllowedLocalSubtitleUrl(subtitlesUrl) ||
    (!subtitlesUrl.includes('.vtt') && !subtitlesUrl.includes('subtitles'))
  ) {
    return;
  }

  const track = document.createElement('track');
  track.id = 'subtitle-track';
  track.kind = 'subtitles';
  track.label = 'Subtitles';
  track.srclang = 'en';
  track.src = subtitlesUrl;
  track.default = true;
  videoEl.appendChild(track);
}

function showCodecErrorBanner(message) {
  const banner = document.getElementById('codec-error-banner');
  const msgEl = document.getElementById('codec-error-message');
  if (msgEl && message) {
    msgEl.textContent = message;
  }
  if (banner) {
    banner.classList.remove('hidden');
  }
}

function hideCodecErrorBanner() {
  const banner = document.getElementById('codec-error-banner');
  if (banner) {
    banner.classList.add('hidden');
  }
}

async function invokeOpenExternalPlayer(streamUrl) {
  if (!streamUrl) return;
  const statusEl = document.getElementById('player-status');
  try {
    if (window.omniPlayer && typeof window.omniPlayer.openExternalPlayer === 'function') {
      await window.omniPlayer.openExternalPlayer(streamUrl);
      return;
    }
    if (window.arc && typeof window.arc.openExternalPlayer === 'function') {
      await window.arc.openExternalPlayer(streamUrl);
      return;
    }
    if (typeof require !== 'undefined') {
      const { ipcRenderer } = require('electron');
      await ipcRenderer.invoke('arc:open-external-player', streamUrl);
    }
  } catch (err) {
    console.error('Failed to invoke arc:open-external-player:', err);
    if (statusEl) {
      statusEl.textContent = err?.message || 'External player handoff failed';
    }
    showCodecErrorBanner(err?.message || 'External player handoff failed.');
  }
}

function initPlayer() {
  const videoEl = document.getElementById('video-player');
  const titleEl = document.getElementById('media-title');
  const statusEl = document.getElementById('player-status');
  const btnExternal = document.getElementById('btn-open-external-player');

  if (!videoEl) return;

  const telemetryEl = document.getElementById('player-telemetry');
  const codecProbes = probeHardwareAccelerationAndCodecs();
  if (telemetryEl) {
    const fmt = (v) => (v === 'probably' ? 'HW/Full' : v === 'maybe' ? 'Maybe' : 'No');
    telemetryEl.textContent = `H.264: ${fmt(codecProbes.h264)} • HEVC: ${fmt(codecProbes.hevc)} • VP9: ${fmt(codecProbes.vp9)} • AV1: ${fmt(codecProbes.av1)}`;
  }

  const urlParams = new URLSearchParams(window.location.search);
  const rawStreamParam = urlParams.get('stream') || '';
  const streamParam = isAllowedLocalSubtitleUrl(rawStreamParam) || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(rawStreamParam) ? rawStreamParam : '';
  const subtitleParam = urlParams.get('subtitles') || urlParams.get('vtt') || '';
  const titleParam = urlParams.get('title') || '';

  currentStreamUrl = streamParam || rawStreamParam;

  if (titleParam && titleEl) {
    titleEl.textContent = titleParam;
  } else if (streamParam && titleEl) {
    try {
      const parsed = new URL(streamParam);
      titleEl.textContent = decodeURIComponent(parsed.pathname.split('/').pop() || streamParam);
    } catch (_) {
      titleEl.textContent = streamParam;
    }
  } else if (rawStreamParam && titleEl) {
    titleEl.textContent = 'Blocked Stream URL';
  }

  if (btnExternal) {
    btnExternal.addEventListener('click', () => {
      invokeOpenExternalPlayer(currentStreamUrl);
    });
  }

  videoEl.addEventListener('error', (_evt) => {
    const err = videoEl.error;
    let isUnsupported = false;
    let message = 'An error occurred during media playback.';

    if (err) {
      if (err.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || err.code === 4) {
        isUnsupported = true;
        message = 'Unsupported codec or media format. Chromium cannot decode this stream natively. Open in an external player like IINA or VLC.';
      } else if (err.code === MediaError.MEDIA_ERR_DECODE) {
        isUnsupported = true;
        message = 'Media decode error. The video stream may contain unsupported profiles or corrupt packets.';
      }
    }

    if (isUnsupported) {
      showCodecErrorBanner(message);
      if (statusEl) statusEl.textContent = 'Codec Unsupported';
    }
  });

  videoEl.addEventListener('loadedmetadata', () => {
    hideCodecErrorBanner();
    if (statusEl) {
      statusEl.textContent = `${videoEl.videoWidth}x${videoEl.videoHeight} • ${Math.round(videoEl.duration || 0)}s`;
    }
  });

  videoEl.addEventListener('playing', () => {
    hideCodecErrorBanner();
    if (statusEl) statusEl.textContent = 'Playing';
  });

  videoEl.addEventListener('pause', () => {
    if (statusEl) statusEl.textContent = 'Paused';
  });

  if (streamParam) {
    detachSubtitleTracks(videoEl);
    if (subtitleParam) {
      loadSubtitleTrack(videoEl, subtitleParam);
    }
    videoEl.src = streamParam;
    videoEl.load();
  } else if (rawStreamParam) {
    if (statusEl) statusEl.textContent = 'Blocked non-loopback stream';
    showCodecErrorBanner(
      'Blocked non-loopback stream URL. Omni Player only plays local loopback streams (127.0.0.1 / localhost). Hand off playback to an external player if trusted.'
    );
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPlayer);
} else {
  initPlayer();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    probeHardwareAccelerationAndCodecs,
    detachSubtitleTracks,
    loadSubtitleTrack,
    showCodecErrorBanner,
    invokeOpenExternalPlayer,
  };
}
