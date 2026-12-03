import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { printHtmlDocument } from '../../utils/printHtml';

describe('printHtmlDocument', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('prints via hidden iframe without triggering window.open popup blocking', () => {
    const windowOpenSpy = vi.spyOn(window, 'open');
    const mockPrint = vi.fn();
    const mockFocus = vi.fn();
    const mockOpen = vi.fn();
    const mockWrite = vi.fn();
    const mockClose = vi.fn();

    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'iframe') {
        Object.defineProperty(el, 'contentWindow', {
          value: {
            focus: mockFocus,
            print: mockPrint,
            addEventListener: vi.fn(),
            document: { open: mockOpen, write: mockWrite, close: mockClose },
          },
          configurable: true,
        });
        Object.defineProperty(el, 'contentDocument', {
          value: { open: mockOpen, write: mockWrite, close: mockClose },
          configurable: true,
        });
      }
      return el;
    }) as typeof document.createElement);

    const result = printHtmlDocument('<html><body>Z-Report</body></html>', { delayMs: 200 });

    expect(result).toBe(true);
    expect(windowOpenSpy).not.toHaveBeenCalled();
    expect(mockWrite).toHaveBeenCalledWith('<html><body>Z-Report</body></html>');
    expect(mockClose).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(200);
    expect(mockFocus).toHaveBeenCalledTimes(1);
    expect(mockPrint).toHaveBeenCalledTimes(1);
  });

  it('returns false when both iframe context and window.open popup are blocked', () => {
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'iframe') {
        Object.defineProperty(el, 'contentWindow', { value: null, configurable: true });
        Object.defineProperty(el, 'contentDocument', { value: null, configurable: true });
      }
      return el;
    }) as typeof document.createElement);
    vi.spyOn(window, 'open').mockReturnValue(null);

    const result = printHtmlDocument('<html><body>Blocked</body></html>');
    expect(result).toBe(false);
  });
});
