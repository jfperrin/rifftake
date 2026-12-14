// One reversible layout per linked pair. Moving an existing tab keeps its
// document, media element and extension port alive.
function createRifflineSplit(localId, youtubeId, onStatus) {
  let saved
  let queue = Promise.resolve()
  const { tabs, windows } = globalThis.browser ?? chrome

  async function arrange(bounds) {
    const { left, top, width, height } = bounds
    if (![left, top, width, height].every(Number.isSafeInteger) || width < 2 || height < 1) {
      throw new Error('Dimensions d’écran indisponibles.')
    }
    const [local, video] = await Promise.all([tabs.get(localId), tabs.get(youtubeId)])
    const ids = [...new Set([local.windowId, video.windowId])]
    const origins = await Promise.all(ids.map(id => windows.get(id)))
    if (origins.some(win => win.type !== 'normal')) throw new Error('Fenêtre Chrome normale requise.')

    // Keep Riffline in its original window, even if these are its only tabs.
    // Save the normal dimensions, not the maximized screen rectangle.
    saved = { origins, pair: [local, video] }
    for (const win of origins) {
      const normal = win.state === 'normal' ? win : await windows.update(win.id, { state: 'normal' })
      win.bounds = { left: normal.left, top: normal.top, width: normal.width, height: normal.height }
    }
    let videoWindow = video.windowId
    if (local.windowId === videoWindow) {
      const detached = await windows.create({ tabId: youtubeId, type: 'normal', focused: video.active })
      videoWindow = detached?.id ?? (await tabs.get(youtubeId)).windowId
      if (detached?.state !== 'normal') await windows.update(videoWindow, { state: 'normal' })
    }
    const split = Math.round(width * .45)
    await windows.update(videoWindow, { left, top, width: split, height })
    await windows.update(local.windowId, { left: left + split, top, width: width - split, height })
    await tabs.update(youtubeId, { active: true })
    await tabs.update(localId, { active: true })
  }

  async function undo() {
    if (!saved) return true
    const { origins, pair } = saved
    saved = undefined
    let complete = true
    for (const origin of origins) {
      let destination = await windows.get(origin.id).catch(() => null)
      const members = pair.filter(tab => tab.windowId === origin.id)
      for (const tab of members) {
        const current = await tabs.get(tab.id).catch(() => null)
        if (!current) continue
        // Closing the last Riffline tab can also remove its window. In that
        // case give the surviving YouTube window the original dimensions.
        if (!destination) destination = await windows.get(current.windowId).catch(() => null)
        if (!destination || destination.id === current.windowId) continue
        try {
          await tabs.move(tab.id, { windowId: destination.id, index: tab.index })
          if (tab.active) await tabs.update(tab.id, { active: true })
        } catch { complete = false }
      }
      if (!destination || !origin.bounds) continue
      try {
        if (destination.state !== 'normal') await windows.update(destination.id, { state: 'normal' })
        await windows.update(destination.id, origin.bounds)
        if (origin.state !== 'normal') await windows.update(destination.id, { state: origin.state })
      } catch { complete = false }
    }
    return complete
  }

  function schedule(toggle, bounds) {
    // Serialize a double click or disconnection during windows.create.
    queue = queue.then(async () => {
      let error
      if (toggle && !saved) {
        try { await arrange(bounds) }
        catch {
          await undo()
          error = 'Impossible de fractionner ces fenêtres.'
        }
      } else if (!await undo()) {
        error = 'Le navigateur n’a pas pu rétablir toutes les fenêtres.'
      }
      onStatus(!!saved, error)
    })
    return queue
  }

  return { toggle: bounds => schedule(true, bounds), restore: () => schedule(false) }
}
