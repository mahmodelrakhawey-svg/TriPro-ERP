import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

vi.mock('../services/telemetryService', () => ({
  telemetryService: {
    captureException: vi.fn(),
  },
}));

const Bomb = ({ shouldThrow }: { shouldThrow: boolean }) => {
  if (shouldThrow) {
    throw new Error('Test crash');
  }
  return <div>الشاشة تعمل بنجاح</div>;
};

describe('🛡️ ErrorBoundary Auto-Recovery Tests', () => {
  it('يعزل الخطأ ثم يتعافى تلقائياً عند تغير المسار (resetKey)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { rerender } = render(
      <ErrorBoundary resetKey="/broken-route" fallbackTitle="خطأ في الشاشة">
        <Bomb shouldThrow={true} />
      </ErrorBoundary>
    );

    expect(screen.getByText('خطأ في الشاشة')).toBeTruthy();

    rerender(
      <ErrorBoundary resetKey="/healthy-route" fallbackTitle="خطأ في الشاشة">
        <Bomb shouldThrow={false} />
      </ErrorBoundary>
    );

    expect(screen.getByText('الشاشة تعمل بنجاح')).toBeTruthy();
    spy.mockRestore();
  });
});
