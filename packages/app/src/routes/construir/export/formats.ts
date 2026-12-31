import type { ExportFormat, ExportViewport } from '@prdm/contracts';
import { exchangeMessages } from './exchange.messages.js';

export const formatLabel = (format: ExportFormat): string => exchangeMessages().formats[format];

export const viewportLabel = (viewport: ExportViewport): string => exchangeMessages().viewports[viewport];

export const shortLabel = (format: ExportFormat): string => (format === 'png' ? exchangeMessages().shortPng : formatLabel(format));
