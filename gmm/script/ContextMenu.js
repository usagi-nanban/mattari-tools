function setupContextMenu() {
  const contextMenu = document.createElement('div');
  contextMenu.id = 'timelineContextMenu';
  contextMenu.className = 'context-menu';
  contextMenu.style.cssText = `
    position: fixed;
    background: var(--bg-panel);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 4px 0;
    box-shadow: 0 2px 10px rgba(0,0,0,0.5);
    z-index: 1000;
    display: none;
    min-width: 150px;
  `;
  
  document.body.appendChild(contextMenu);

  function createMenuItem(text, icon, action) {
    const item = document.createElement('div');
    item.className = 'context-menu-item';
    item.style.cssText = `
      padding: 6px 12px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      color: #fff;
      font-size: 0.75rem;
    `;
    
    item.innerHTML = `<span>${icon}</span><span>${text}</span>`;
    
    item.addEventListener('click', () => {
      action();
      hideContextMenu();
    });
    
    item.addEventListener('mouseenter', () => {
      item.style.backgroundColor = 'var(--accent)';
    });
    
    item.addEventListener('mouseleave', () => {
      item.style.backgroundColor = 'transparent';
    });
    
    return item;
  }

  function hideContextMenu() {
    contextMenu.style.display = 'none';
  }

  tracksContent.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    contextMenu.innerHTML = '';
    
    const rect = tracksScrollArea.getBoundingClientRect();
    const clickX = e.clientX - rect.left + tracksScrollArea.scrollLeft;
    const clickTime = Math.max(0, clickX / pxPerSec);
    
    let clickedClip = null;
    const trackRows = Array.from(document.querySelectorAll('.track-row'));
    
    for (let row of trackRows) {
      const rRect = row.getBoundingClientRect();
      if (e.clientY >= rRect.top && e.clientY <= rRect.bottom) {
        const trackId = row.dataset.trackId;
        const trackClips = project.clips.filter(c => c.trackId === trackId);
        
        for (let clip of trackClips) {
          if (clickTime >= clip.start && clickTime < clip.start + clip.duration) {
            clickedClip = clip;
            break;
          }
        }
        
        if (clickedClip) break;
      }
    }
    
    if (clickedClip) {
      contextMenu.appendChild(createMenuItem('コピー', '📋', () => {
        selectedClipIds.clear();
        selectedClipIds.add(clickedClip.id);
        
        copiedClips = [JSON.parse(JSON.stringify(clickedClip))];
        updateClipPropsUI();
        renderTimelineClips();
      }));
      
      contextMenu.appendChild(createMenuItem('削除', '🗑️', () => {
        selectedClipIds.clear();
        selectedClipIds.add(clickedClip.id);
        deleteSelectedClips();
      }));
      
      contextMenu.appendChild(createMenuItem('バーの地点で分割', '✂️', () => {
        selectedClipIds.clear();
        selectedClipIds.add(clickedClip.id);
        splitSelectedClip();
      }));
    } else {
      contextMenu.appendChild(createMenuItem('貼り付け', '📋', () => {
        if (copiedClips.length > 0) {
          let targetTrackId = null;
          
          for (let row of trackRows) {
            const rRect = row.getBoundingClientRect();
            if (e.clientY >= rRect.top && e.clientY <= rRect.bottom) {
              targetTrackId = row.dataset.trackId;
              break;
            }
          }
          
          if (!targetTrackId) {
            targetTrackId = project.tracks[0]?.id;
          }
          
          saveUndoState();
          const newSelectedIds = new Set();
          const minStart = Math.min(...copiedClips.map(c => c.start));
          const timeOffset = clickTime - minStart;

          copiedClips.forEach(c => {
            const newClip = JSON.parse(JSON.stringify(c));
            newClip.id = 'clip_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
            
            newClip.start = findNextNonOverlappingStart(targetTrackId, Math.max(0, newClip.start + timeOffset), newClip.duration);
            newClip.trackId = targetTrackId;
            
            project.clips.push(newClip);
            newSelectedIds.add(newClip.id);
          });

          selectedClipIds = newSelectedIds;
          recalcProjectDuration();
          updateTimelineScale();
          updateClipPropsUI();
          renderTimelineClips();
          renderCanvas();
        }
      }));
    }
    
    contextMenu.style.display = 'block';
    contextMenu.style.left = `${e.clientX}px`;
    contextMenu.style.top = `${e.clientY}px`;
    
    const menuRect = contextMenu.getBoundingClientRect();
    if (menuRect.right > window.innerWidth) {
      contextMenu.style.left = `${e.clientX - menuRect.width}px`;
    }
    if (menuRect.bottom > window.innerHeight) {
      contextMenu.style.top = `${e.clientY - menuRect.height}px`;
    }
  });

  document.addEventListener('click', (e) => {
    if (!contextMenu.contains(e.target)) {
      hideContextMenu();
    }
  });
}

window.setupContextMenu = setupContextMenu;