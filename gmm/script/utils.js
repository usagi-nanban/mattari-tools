function getAnimVal(clip, propKey, defaultVal = 0) {
  if (!clip.anim || !clip.anim[propKey]) {
    return clip[propKey] !== undefined ? clip[propKey] : defaultVal;
  }
  const anim = clip.anim[propKey];
  const mode = anim.mode || 'none';
  const startVal = anim.start !== undefined ? anim.start : (clip[propKey] !== undefined ? clip[propKey] : defaultVal);

  if (mode === 'none') return startVal;

  const endVal = anim.end !== undefined ? anim.end : startVal;
  let p = (currentTime - clip.start) / (clip.duration || 1);
  p = Math.max(0, Math.min(1, p));

  const easing = Math.max(1, Math.min(8, Number(anim.easing) || 3));
  let easeP = p;
  if (mode === 'linear') {
    easeP = p;
  } else if (mode === 'easeIn') {
    easeP = Math.pow(p, easing);
  } else if (mode === 'easeOut') {
    easeP = 1 - Math.pow(1 - p, easing);
  } else if (mode === 'easeInOut') {
    easeP = p < 0.5
      ? 0.5 * Math.pow(p * 2, easing)
      : 1 - 0.5 * Math.pow((1 - p) * 2, easing);
  }

  return startVal + (endVal - startVal) * easeP;
}

function getFadeFactor(clip, time) {
  const relTime = time - clip.start;
  const remTime = (clip.start + clip.duration) - time;
  let inFactor = 1;
  let outFactor = 1;

  if (clip.fadeIn && clip.fadeIn > 0) {
    inFactor = Math.max(0, Math.min(1, relTime / clip.fadeIn));
  }
  if (clip.fadeOut && clip.fadeOut > 0) {
    outFactor = Math.max(0, Math.min(1, remTime / clip.fadeOut));
  }
  return inFactor * outFactor;
}

function hasOverlap(trackId, start, duration, excludeClipIds = []) {
  const end = start + duration;
  const excludes = Array.isArray(excludeClipIds) ? excludeClipIds : [excludeClipIds];
  return project.clips.some(c => {
    if (excludes.includes(c.id)) return false;
    if (c.trackId !== trackId) return false;
    const cEnd = c.start + c.duration;
    return Math.max(start, c.start) < Math.min(end, cEnd) - 0.001;
  });
}

function findNextNonOverlappingStart(trackId, targetStart, duration, excludeClipIds = []) {
  const excludes = Array.isArray(excludeClipIds) ? excludeClipIds : [excludeClipIds];
  let candidate = Math.max(0, Number(targetStart) || 0);
  const length = Math.max(0.1, Number(duration) || 0.1);
  const clipsInTrack = project.clips
    .filter(c => c.trackId === trackId && !excludes.includes(c.id))
    .sort((a, b) => a.start - b.start);

  // 自動追加では指定時刻より前へ戻さず、衝突するアイテムの後ろへ順に送る。
  let moved = true;
  while (moved) {
    moved = false;
    for (const c of clipsInTrack) {
      const candidateEnd = candidate + length;
      const otherEnd = c.start + c.duration;
      if (Math.max(candidate, c.start) < Math.min(candidateEnd, otherEnd) - 0.001) {
        candidate = otherEnd;
        moved = true;
        break;
      }
    }
  }
  return candidate;
}


// 複数クリップのペーストでは、相対的な時間配置を保ったまま
// 既存クリップとの衝突を避けるため、グループ全体に加える時間差を求める。
function calculatePasteGroupShift(copiedClips, requestedOffset, existingClips) {
  if (!Array.isArray(copiedClips) || copiedClips.length === 0) return 0;
  let shift = 0;
  const maxIterations = Math.max(1, existingClips.length * copiedClips.length + 1);

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    let requiredShift = 0;
    for (const copied of copiedClips) {
      const start = Math.max(0, Number(copied.start) + Number(requestedOffset || 0) + shift);
      const end = start + Math.max(0.1, Number(copied.duration) || 0.1);
      for (const existing of existingClips) {
        if (existing.trackId !== copied.trackId) continue;
        const existingStart = Math.max(0, Number(existing.start) || 0);
        const existingEnd = existingStart + Math.max(0.1, Number(existing.duration) || 0.1);
        if (Math.max(start, existingStart) < Math.min(end, existingEnd) - 0.001) {
          requiredShift = Math.max(requiredShift, existingEnd - start + 0.001);
        }
      }
    }
    if (requiredShift <= 0.001) return shift;
    shift += requiredShift;
  }
  return shift;
}

function findNearestNonOverlappingStart(trackId, targetStart, duration, excludeId, initialStart) {
  if (!hasOverlap(trackId, targetStart, duration, [excludeId])) {
    return Math.max(0, targetStart);
  }

  const clipsInTrack = project.clips
    .filter(c => c.trackId === trackId && c.id !== excludeId)
    .sort((a, b) => a.start - b.start);

  const isMovingRight = (initialStart !== undefined) ? (targetStart >= initialStart) : true;

  if (isMovingRight) {
    for (let c of clipsInTrack) {
      const cEnd = c.start + c.duration;
      if (Math.max(targetStart, c.start) < Math.min(targetStart + duration, cEnd) - 0.001) {
        let candidate = c.start - duration;
        if (candidate >= 0 && !hasOverlap(trackId, candidate, duration, [excludeId])) {
          return candidate;
        }
      }
    }
  } else {
    for (let i = clipsInTrack.length - 1; i >= 0; i--) {
      let c = clipsInTrack[i];
      const cEnd = c.start + c.duration;
      if (Math.max(targetStart, c.start) < Math.min(targetStart + duration, cEnd) - 0.001) {
        let candidate = cEnd;
        if (!hasOverlap(trackId, candidate, duration, [excludeId])) {
          return candidate;
        }
      }
    }
  }

  let bestPos = targetStart;
  let minDiff = Infinity;

  const checkCandidate = (pos) => {
    if (pos >= 0 && !hasOverlap(trackId, pos, duration, [excludeId])) {
      const diff = Math.abs(targetStart - pos);
      if (diff < minDiff) {
        minDiff = diff;
        bestPos = pos;
      }
    }
  };

  checkCandidate(0);
  clipsInTrack.forEach(c => {
    checkCandidate(c.start + c.duration);
    checkCandidate(c.start - duration);
  });

  return bestPos;
}

function formatTime(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}

function parseTimeToSeconds(str) {
  if (!str) return 0;
  str = str.trim();
  if (str.includes(':')) {
    const parts = str.split(':');
    const m = parseFloat(parts[0]) || 0;
    const s = parseFloat(parts[1]) || 0;
    return m * 60 + s;
  }
  return parseFloat(str) || 0;
}
function getEffectAnimVal(effect, propKey, clip, defaultVal = 0, timelineTime = currentTime) {
  if (!effect) return defaultVal;
  const anim = effect.anim && effect.anim[propKey];
  if (!anim) return effect[propKey] !== undefined ? Number(effect[propKey]) : defaultVal;
  const start = Number(anim.start !== undefined ? anim.start : (effect[propKey] !== undefined ? effect[propKey] : defaultVal));
  if ((anim.mode || 'none') === 'none') return start;
  const end = Number(anim.end !== undefined ? anim.end : start);
  const duration = Math.max(0.001, Number(clip?.duration) || 1);
  const sampleTime = Number.isFinite(Number(timelineTime)) ? Number(timelineTime) : currentTime;
  const p = Math.max(0, Math.min(1, (sampleTime - (Number(clip?.start) || 0)) / duration));
  const easing = Math.max(1, Math.min(8, Number(anim.easing) || 3));
  let eased = p;
  if (anim.mode === 'easeIn') eased = Math.pow(p, easing);
  else if (anim.mode === 'easeOut') eased = 1 - Math.pow(1 - p, easing);
  else if (anim.mode === 'easeInOut') eased = p < 0.5 ? 0.5 * Math.pow(p * 2, easing) : 1 - 0.5 * Math.pow((1 - p) * 2, easing);
  return start + (end - start) * eased;
}
