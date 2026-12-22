function formatTime(seconds: number) {
  const totalSeconds = Math.floor(seconds);
  const secondsPerMinute = 60;
  const secondsPerHour = secondsPerMinute * 60;
  const hourCount = Math.floor(totalSeconds / secondsPerHour);
  const minuteCount = Math.floor((totalSeconds % secondsPerHour) / secondsPerMinute);
  const secondCount = totalSeconds % secondsPerMinute;
  const minuteLabel = String(minuteCount).padStart(2, "0");
  const secondLabel = String(secondCount).padStart(2, "0");

  if (hourCount > 0) {
    return `${String(hourCount).padStart(2, "0")}:${minuteLabel}:${secondLabel}`;
  }

  return `${minuteLabel}:${secondLabel}`;
}

// iPhone Safari has no element fullscreen and only shows the video itself full screen
type WebKitVideoElement = {
  webkitEnterFullscreen?: () => void;
} & HTMLVideoElement;

// Draws the active cue in the player and the CC button turns it on and off.
// The browser draws the captions itself where the player's own layer cannot show.
function setupCaptions(player: HTMLElement, video: WebKitVideoElement) {
  const trackElement = video.querySelector<HTMLTrackElement>("track[kind='captions']");

  if (!trackElement) {
    return;
  }

  const track = trackElement.track;
  const overlay = player.querySelector<HTMLElement>("[data-video-captions]")!;
  const overlayText = player.querySelector<HTMLElement>("[data-video-captions-text]")!;
  const toggleButton = player.querySelector<HTMLButtonElement>("[data-video-captions-toggle]")!;
  let captionsOn = true;

  function updateOverlay() {
    // `getCueAsHTML` parses the cue's WebVTT markup, so tags drop out and line breaks stay
    const lines = [...(track.activeCues ?? [])].map(
      (cue) => (cue as VTTCue).getCueAsHTML().textContent ?? "",
    );
    const text = lines.join("\n").trim();
    overlayText.textContent = text;
    overlay.hidden = !captionsOn || text === "";
  }

  function showInPlayer() {
    track.mode = "hidden";
    updateOverlay();
  }

  toggleButton.addEventListener("click", () => {
    captionsOn = !captionsOn;
    toggleButton.setAttribute("aria-pressed", String(captionsOn));
    updateOverlay();
  });

  track.addEventListener("cuechange", updateOverlay);
  trackElement.addEventListener("load", updateOverlay);
  // iPhone Safari's own full screen shows only the video, so the browser draws the captions there
  video.addEventListener("webkitbeginfullscreen", () => {
    track.mode = captionsOn ? "showing" : "disabled";
  });
  video.addEventListener("webkitendfullscreen", showInPlayer);
  showInPlayer();
}

export function setupVideoPlayers(root: ParentNode) {
  for (const player of root.querySelectorAll<HTMLElement>("[data-video-player]")) {
    const video = player.querySelector<WebKitVideoElement>("[data-video-media]")!;
    const source = video.querySelector<HTMLSourceElement>("source")!;
    const controls = player.querySelector<HTMLElement>("[data-video-custom-controls]")!;
    const overlayPlayButton = player.querySelector<HTMLButtonElement>("[data-video-overlay-play]")!;
    const toggleButton = player.querySelector<HTMLButtonElement>("[data-video-toggle]")!;
    const togglePlayIcon = player.querySelector<HTMLElement>("[data-video-toggle-play]")!;
    const togglePauseIcon = player.querySelector<HTMLElement>("[data-video-toggle-pause]")!;
    const seekInput = player.querySelector<HTMLInputElement>('[data-texture="halftone"] input')!;
    const timeOutput = player.querySelector<HTMLOutputElement>("[data-video-time]")!;
    const volumeControl = player.querySelector<HTMLDetailsElement>("[data-video-volume-control]")!;
    const volumeSummary = volumeControl.querySelector<HTMLElement>("summary")!;
    const volumeAdjustParts = player.querySelectorAll<HTMLElement>("[data-video-volume-adjust]");
    const volumeInput = volumeControl.querySelector<HTMLInputElement>(
      '[data-texture="rules"] input',
    )!;
    const volumeLevelOutput = player.querySelector<HTMLOutputElement>("[data-video-volume-level]")!;
    const muteButton = player.querySelector<HTMLButtonElement>("[data-video-mute]")!;
    const muteLabel = player.querySelector<HTMLElement>("[data-video-mute-label]")!;
    const unmuteLabel = player.querySelector<HTMLElement>("[data-video-unmute-label]")!;
    const muteHighIcon = player.querySelector<HTMLElement>("[data-video-mute-high]")!;
    const muteMutedIcon = player.querySelector<HTMLElement>("[data-video-mute-muted]")!;
    const volumeHighIcon = player.querySelector<HTMLElement>("[data-video-volume-high]")!;
    const volumeMutedIcon = player.querySelector<HTMLElement>("[data-video-volume-muted]")!;
    const fullscreenButton = player.querySelector<HTMLButtonElement>("[data-video-fullscreen]")!;
    const enterFullscreenIcon = player.querySelector<HTMLElement>("[data-video-enter-fullscreen]")!;
    const exitFullscreenIcon = player.querySelector<HTMLElement>("[data-video-exit-fullscreen]")!;
    const status = player.querySelector<HTMLElement>("[data-video-status]")!;
    const volumePercentScale = 100;
    const keyboardSeekSeconds = 5;
    const supportsFullscreen =
      typeof player.requestFullscreen === "function" &&
      typeof document.exitFullscreen === "function";
    const supportsVideoFullscreen = typeof video.webkitEnterFullscreen === "function";
    let lastAudibleVolume = video.volume > 0 ? video.volume : volumeInput.valueAsNumber;
    let updatingSeekFromMedia = false;
    let updatingVolumeFromMedia = false;
    let draggingSeek = false;

    function updateTime() {
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const currentTimeLabel = formatTime(currentTime);
      const durationLabel = formatTime(duration);

      // Seeking needs the duration, which is unknown until the metadata loads
      seekInput.disabled = duration <= 0;
      seekInput.setAttribute("aria-valuetext", `${currentTimeLabel} of ${durationLabel}`);
      // Leave the slider where the pointer holds it
      if (!draggingSeek) {
        updatingSeekFromMedia = true;
        seekInput.value = String(duration > 0 ? currentTime / duration : 0);
        seekInput.dispatchEvent(new Event("input", { bubbles: true }));
        updatingSeekFromMedia = false;
      }
      timeOutput.textContent = `${currentTimeLabel} / ${durationLabel}`;
    }

    function updatePlayback() {
      const isPaused = video.paused;
      overlayPlayButton.hidden = !isPaused;
      toggleButton.setAttribute("aria-label", isPaused ? "Play video" : "Pause video");
      togglePlayIcon.hidden = !isPaused;
      togglePauseIcon.hidden = isPaused;
      if (video.ended) {
        status.textContent = "Ended";
      } else {
        status.textContent = isPaused ? "Paused" : "Playing";
      }
    }

    function updateVolume() {
      const isMuted = video.muted || video.volume === 0;
      const volumePercent = Math.round(video.volume * volumePercentScale);
      if (video.volume > 0) {
        lastAudibleVolume = video.volume;
      }

      updatingVolumeFromMedia = true;
      volumeInput.value = String(video.volume);
      volumeInput.setAttribute("aria-valuetext", `${String(volumePercent)} percent`);
      volumeInput.dispatchEvent(new Event("input", { bubbles: true }));
      updatingVolumeFromMedia = false;
      volumeLevelOutput.textContent = isMuted ? "Muted" : `${String(volumePercent)}%`;
      muteButton.setAttribute("aria-label", isMuted ? "Unmute video" : "Mute video");
      muteButton.setAttribute("aria-pressed", String(isMuted));
      muteLabel.hidden = isMuted;
      unmuteLabel.hidden = !isMuted;
      muteHighIcon.hidden = isMuted;
      muteMutedIcon.hidden = !isMuted;
      volumeHighIcon.hidden = isMuted;
      volumeMutedIcon.hidden = !isMuted;
    }

    function updateFullscreen() {
      const isFullscreen = document.fullscreenElement === player;
      fullscreenButton.hidden = !supportsFullscreen && !supportsVideoFullscreen;
      fullscreenButton.setAttribute(
        "aria-label",
        isFullscreen ? "Exit full screen" : "Enter full screen",
      );
      enterFullscreenIcon.hidden = isFullscreen;
      exitFullscreenIcon.hidden = !isFullscreen;
    }

    function togglePlayback() {
      if (video.paused) {
        video.play().catch(() => {
          status.textContent = "Playback unavailable";
        });
        return;
      }

      video.pause();
    }

    function showUnavailable() {
      status.textContent = "Video unavailable";
    }

    function closeVolumeControl() {
      volumeControl.open = false;
    }

    overlayPlayButton.addEventListener("click", togglePlayback);
    toggleButton.addEventListener("click", togglePlayback);
    video.addEventListener("click", togglePlayback);

    seekInput.addEventListener("input", () => {
      if (updatingSeekFromMedia) {
        return;
      }

      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      if (duration > 0) {
        video.currentTime = seekInput.valueAsNumber * duration;
      }
    });

    // Arrow keys jump by seconds instead of one step of the 0 to 1 range
    seekInput.addEventListener("keydown", (event) => {
      const backKeys = ["ArrowLeft", "ArrowDown"];
      const forwardKeys = ["ArrowRight", "ArrowUp"];
      const isBack = backKeys.includes(event.key);
      const isForward = forwardKeys.includes(event.key);
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      if ((!isBack && !isForward) || duration <= 0) {
        return;
      }

      event.preventDefault();
      const offset = isBack ? -keyboardSeekSeconds : keyboardSeekSeconds;
      video.currentTime = Math.min(duration, Math.max(0, video.currentTime + offset));
      updateTime();
    });

    seekInput.addEventListener("pointerdown", () => {
      draggingSeek = true;
    });

    function endSeekDrag() {
      if (!draggingSeek) {
        return;
      }

      draggingSeek = false;
      updateTime();
    }

    window.addEventListener("pointerup", endSeekDrag);
    window.addEventListener("pointercancel", endSeekDrag);

    volumeInput.addEventListener("input", () => {
      if (updatingVolumeFromMedia) {
        return;
      }

      video.volume = volumeInput.valueAsNumber;
      video.muted = video.volume === 0;
    });

    muteButton.addEventListener("click", () => {
      const isMuted = video.muted || video.volume === 0;
      if (isMuted) {
        video.volume = lastAudibleVolume;
        video.muted = false;
        return;
      }

      video.muted = true;
    });

    volumeControl.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && volumeControl.open) {
        closeVolumeControl();
        volumeSummary.focus();
      }
    });

    document.addEventListener("pointerdown", (event) => {
      if (volumeControl.open && !volumeControl.contains(event.target as Node)) {
        closeVolumeControl();
      }
    });

    fullscreenButton.addEventListener("click", () => {
      if (!supportsFullscreen) {
        try {
          video.webkitEnterFullscreen?.();
        } catch {
          fullscreenButton.hidden = true;
          status.textContent = "Full screen unavailable";
        }
        return;
      }

      const fullscreenChange =
        document.fullscreenElement === player
          ? document.exitFullscreen()
          : player.requestFullscreen();
      void fullscreenChange.catch(() => {
        fullscreenButton.hidden = true;
        status.textContent = "Full screen unavailable";
      });
    });

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("loadedmetadata", updateTime);
    video.addEventListener("durationchange", updateTime);
    video.addEventListener("play", updatePlayback);
    video.addEventListener("pause", updatePlayback);
    video.addEventListener("ended", updatePlayback);
    video.addEventListener("volumechange", updateVolume);
    video.addEventListener("error", showUnavailable);
    // A failed <source> reports its error on the source element, not the video
    source.addEventListener("error", showUnavailable);
    document.addEventListener("fullscreenchange", updateFullscreen);

    video.volume = volumeInput.valueAsNumber;
    // iPhone Safari ignores volume set from script, so only mute stays
    const volumeIsSettable = video.volume === volumeInput.valueAsNumber;
    for (const part of volumeAdjustParts) {
      part.hidden = !volumeIsSettable;
    }
    updateTime();
    updatePlayback();
    updateVolume();
    updateFullscreen();
    setupCaptions(player, video);
    video.controls = false;
    controls.hidden = false;
  }
}
