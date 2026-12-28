import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PosApi } from '../../shared/pos-api';
import { BUSINESS_DAY_OF_LATE_EVENING, onAPcInUtcLateInTheEvening } from '../test-clock';
import { ReportView } from './ReportView';

let restoreClock: (() => void) | null = null;

afterEach(() => {
  cleanup();
  restoreClock?.();
  restoreClock = null;
});

describe('ReportView', () => {
  it('opens on the day of the business, not on the date of the PC', async () => {
    restoreClock = onAPcInUtcLateInTheEvening();
    // The report never arrives: only the day it asks for matters here.
    const getDailyReport = vi.fn(() => new Promise<never>(() => undefined));

    render(<ReportView posApi={{ getDailyReport } as unknown as PosApi} onBack={vi.fn()} />);

    await waitFor(() => expect(getDailyReport).toHaveBeenCalledWith(BUSINESS_DAY_OF_LATE_EVENING));
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: /Día/ }).value).toBe(BUSINESS_DAY_OF_LATE_EVENING);
  });
});
