export interface ViewerLayout {
  historyWidth: number;
  timelineHeight: number;
  mobileCodeHeight: number;
  mobileTimelineHeight: number;
}

const layoutKey = 'potampad-history-layout';
export const defaultViewerLayout: ViewerLayout = {
  historyWidth: 370,
  timelineHeight: 215,
  mobileCodeHeight: 455,
  mobileTimelineHeight: 215,
};

export const mobileHistoryHeight = 325;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

export function viewerSizeLimits(width: number, height: number) {
  return {
    historyWidth: { min: 240, max: Math.max(240, width - 260) },
    timelineHeight: { min: 180, max: Math.max(180, height - 220) },
    mobileCodeHeight: { min: 240, max: Math.max(height, 500) },
    mobileTimelineHeight: {
      min: 180,
      max: mobileHistoryHeight + defaultViewerLayout.mobileTimelineHeight - 200,
    },
  };
}

export function viewerSizes(
  preferences: ViewerLayout,
  width: number,
  height: number,
): ViewerLayout {
  const limits = viewerSizeLimits(width, height);
  const size = (key: keyof ViewerLayout) =>
    clamp(preferences[key], limits[key].min, limits[key].max);
  return {
    historyWidth: size('historyWidth'),
    timelineHeight: size('timelineHeight'),
    mobileCodeHeight: size('mobileCodeHeight'),
    mobileTimelineHeight: size('mobileTimelineHeight'),
  };
}

export function loadViewerLayout(): ViewerLayout {
  try {
    const value = JSON.parse(localStorage.getItem(layoutKey) ?? '{}');
    const size = (key: keyof ViewerLayout) =>
      typeof value[key] === 'number' && Number.isFinite(value[key])
        ? value[key]
        : defaultViewerLayout[key];
    return {
      historyWidth: size('historyWidth'),
      timelineHeight: size('timelineHeight'),
      mobileCodeHeight: size('mobileCodeHeight'),
      mobileTimelineHeight: size('mobileTimelineHeight'),
    };
  } catch {
    return { ...defaultViewerLayout };
  }
}

export function saveViewerLayout(layout: ViewerLayout): void {
  try {
    localStorage.setItem(layoutKey, JSON.stringify(layout));
  } catch {
    /* Layout remains adjustable when storage is disabled. */
  }
}
