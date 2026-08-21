export class WatchPage {
  /** @param {import('playwright-core').Page} page */
  constructor(page) {
    this.page = page;
  }

  panel() {
    return this.page.locator('#description-inline-expander > .fiq-panel');
  }

  original() {
    return this.page.locator('#original-description');
  }

  sidebarGradeableTiles() {
    return this.page.locator(
      'ytd-watch-next-secondary-results-renderer [data-fixture-kind="gradeable"]',
    );
  }

  sidebarSkippedTiles() {
    return this.page.locator(
      'ytd-watch-next-secondary-results-renderer [data-fixture-kind="shorts"], '
      + 'ytd-watch-next-secondary-results-renderer [data-fixture-kind="live"]',
    );
  }

  async waitForGrade(timeout = 15000) {
    await this.panel().waitFor({ state: 'visible', timeout });
    await this.page.waitForFunction(() => {
      const scores = document.querySelector('.fiq-panel .fiq-scores');
      return !!scores && scores.textContent.includes('insight 8') && scores.textContent.includes('iq 6.5');
    }, null, { timeout });
    await this.sidebarGradeableTiles().locator('.fiq-chip[data-fiq-state="high"]')
      .waitFor({ state: 'visible', timeout });
  }

  async restoreOriginal() {
    await this.page.getByText('show original description', { exact: true }).click();
    await this.original().waitFor({ state: 'visible' });
  }
}
