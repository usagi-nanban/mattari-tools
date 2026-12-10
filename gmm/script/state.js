var project = {
  aspectRatio: "16:9",
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 10,
  tracks: [
    { id: 'track_1', name: 'トラック 1' },
    { id: 'track_2', name: 'トラック 2' },
    { id: 'track_3', name: 'トラック 3' },
    { id: 'track_4', name: 'トラック 4' }
  ],
  clips: []
};

var assets = {};
var pxPerSec = 30;
var currentTime = 0;
var isPlaying = false;
var isExporting = false;
var previewPlaybackRate = 1.0;
var copiedClips = [];
var animationFrameId = null;

var selectedClipIds = new Set();
var isEditingTimeInput = false;
var isSnapEnabled = true;

var globalAudioCtx = null;

var historyStack = [];
var redoStack = [];
const MAX_HISTORY = 30;

const RESOLUTIONS = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1':  { width: 1080, height: 1080 }
};