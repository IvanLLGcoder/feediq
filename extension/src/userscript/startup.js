/**
 * Start the userscript only after its manager-installed stylesheet resolves.
 * @param {{missing:string[], installRuntime:()=>void, installStyle:()=>unknown,
 *   mount:()=>void, startContent:()=>void, fail:(message:string)=>void}} steps
 * @returns {Promise<boolean>}
 */
export async function runUserscriptStartup(steps) {
  if (steps.missing.length) {
    steps.fail(`FeedIQ cannot start: this userscript manager is missing ${steps.missing.join(', ')}.`);
    return false;
  }
  try {
    steps.installRuntime();
    await steps.installStyle();
    steps.mount();
    steps.startContent();
    return true;
  } catch (error) {
    const detail = String((error && error.message) || error || 'unknown startup error');
    steps.fail(`FeedIQ cannot start: ${detail}`);
    return false;
  }
}
