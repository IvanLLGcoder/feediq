export class FeedPage {
  /** @param {import('playwright-core').Page} page */
  constructor(page) {
    this.page = page;
  }

  gradeableTiles() {
    return this.page.locator('ytd-rich-item-renderer[data-fixture-kind="gradeable"]');
  }

  skippedTiles() {
    return this.page.locator(
      'ytd-rich-item-renderer[data-fixture-kind="shorts"], '
      + 'ytd-rich-item-renderer[data-fixture-kind="live"]',
    );
  }

  chips() {
    return this.gradeableTiles().locator('.fiq-chip');
  }

  async waitForGrades(timeout = 20000) {
    const chips = this.chips();
    await chips.first().waitFor({ state: 'visible', timeout });
    await this.page.waitForFunction(() => {
      const expected = document.querySelectorAll(
        'ytd-rich-item-renderer[data-fixture-kind="gradeable"]',
      ).length;
      const graded = [...document.querySelectorAll(
        'ytd-rich-item-renderer[data-fixture-kind="gradeable"] .fiq-chip',
      )].filter((chip) => ['low', 'mid', 'high', 'unsure'].includes(chip.dataset.fiqState));
      return graded.length === expected;
    }, null, { timeout });
  }

  async chipSnapshot() {
    return this.chips().evaluateAll((chips) => chips.map((chip) => ({
      id: chip.dataset.fiqId,
      state: chip.dataset.fiqState,
      text: chip.textContent.trim(),
      background: getComputedStyle(chip).backgroundColor,
    })));
  }

  async showFirstTooltip() {
    await this.chips().first().hover();
    const tip = this.page.locator('.fiq-tip');
    await tip.waitFor({ state: 'visible' });
    return tip.textContent();
  }
}
