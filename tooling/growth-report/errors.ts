export class GrowthReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GrowthReportError';
  }
}
