function saveUndoState() {
  if (historyStack.length >= MAX_HISTORY) historyStack.shift();
  historyStack.push(JSON.stringify(project));
  redoStack.length = 0;
}

function undo() {
  if (historyStack.length === 0) return;
  redoStack.push(JSON.stringify(project));
  const previousState = historyStack.pop();
  project = JSON.parse(previousState);
  selectedClipIds.clear();
  refreshUI();
}

function redo() {
  if (redoStack.length === 0) return;
  historyStack.push(JSON.stringify(project));
  const nextState = redoStack.pop();
  project = JSON.parse(nextState);
  selectedClipIds.clear();
  refreshUI();
}