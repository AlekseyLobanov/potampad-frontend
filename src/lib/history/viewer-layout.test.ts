import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  defaultViewerLayout,
  loadViewerLayout,
  saveViewerLayout,
  viewerSizes,
} from './viewer-layout';

afterEach(() => vi.unstubAllGlobals());

describe('local history layout', () => {
  it('clamps restored panel dimensions to the window without replacing preferences', () => {
    const preferences = {
      historyWidth: 800,
      timelineHeight: 600,
      mobileCodeHeight: 700,
      mobileTimelineHeight: 600,
    };
    expect(viewerSizes(preferences, 720, 430)).toEqual({
      historyWidth: 460,
      timelineHeight: 210,
      mobileCodeHeight: 500,
      mobileTimelineHeight: 340,
    });
    expect(viewerSizes(preferences, 1500, 1000).historyWidth).toBe(800);
    expect(preferences.timelineHeight).toBe(600);
  });

  it('stores dimensions only and preserves separate desktop and mobile choices', () => {
    let saved = '';
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => saved),
      setItem: vi.fn((_key, value: string) => (saved = value)),
    });
    const preferences = {
      ...defaultViewerLayout,
      historyWidth: 450,
      mobileTimelineHeight: 290,
    };
    saveViewerLayout(preferences);
    expect(loadViewerLayout()).toEqual(preferences);
    expect(Object.keys(JSON.parse(saved))).toEqual(
      Object.keys(defaultViewerLayout),
    );
  });

  it('recovers from invalid values and unavailable browser storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{"historyWidth":"oops","timelineHeight":1e999}',
    });
    expect(loadViewerLayout()).toEqual(defaultViewerLayout);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('Storage disabled');
      },
      setItem: () => {
        throw new Error('Storage disabled');
      },
    });
    expect(loadViewerLayout()).toEqual(defaultViewerLayout);
    expect(() => saveViewerLayout(defaultViewerLayout)).not.toThrow();
  });
});
