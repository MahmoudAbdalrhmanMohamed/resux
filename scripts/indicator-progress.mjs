// The loading indicator's announcement, judged inside one transition.
//
// The check this replaces read `aria-valuenow`, slept 400 ms and required the second value to be at least the first.
// That compares across an arbitrary window, and a client navigation is not one continuous ramp: the bar reaches 100 as
// a transition completes, and a following pending state starts the next one at 22. A correct build therefore reported
// "the announced progress went backwards: 100 then 22" about one run in four.
//
// A sample records the transition it belongs to, so the rules here are per transition: the announced value never
// decreases while one transition is pending, and at least one transition announces an advance while it is still
// pending. A restart at 22 in a *new* transition is not a backwards step; a drop from 60 to 20 inside the same
// transition is.

/**
 * @typedef {{ transition: number, value: number, text: string, pending: boolean }} ProgressSample
 */

/** Samples grouped by the transition that produced them, in the order they were taken. */
export function groupByTransition(samples) {
  const groups = new Map();
  for (const sample of samples ?? []) {
    if (!Number.isFinite(sample?.transition) || sample.transition <= 0) {
      continue;
    }
    const group = groups.get(sample.transition) ?? [];
    group.push(sample);
    groups.set(sample.transition, group);
  }
  return [...groups.entries()].sort((left, right) => left[0] - right[0]);
}

/**
 * Returns null when the bar announced its progress, or a sentence naming what it did instead. `null` is the pass case,
 * so a caller can hand the result straight to an assertion.
 *
 * Three things are true of a bar that announces a real navigation, and each is checked per transition:
 *   - it advanced while the transition was still pending, by value or by text;
 *   - it never stepped back mid-transition (60 then 20), which no correct build does;
 *   - a reset to 0 ends the announcement for that transition, because that is the bar returning to idle once the work
 *     is done - the value going 52 then 0 at completion is correct, and a second ramp in the same transition is not.
 *
 * @param {ProgressSample[]} samples
 * @returns {string | null}
 */
export function progressAnnouncementFailure(samples) {
  const groups = groupByTransition(samples);
  if (groups.length === 0) {
    return "the indicator never reported progress during a route transition, so there was nothing to announce";
  }

  // Shape first: a step back or a restart is the more specific fault, and reporting "never changed" for a bar that
  // ramps to 60 and then drops to 20 would name the wrong thing.
  let lastValue = 0;
  for (const [transition, group] of groups) {
    let reported = false;
    let reset = false;
    for (const sample of group) {
      if (sample.value === 0) {
        // A reset ends the announcement for this transition, but only after there was something to end: the first
        // sample of a transition is legitimately 0 while the bar is still idle.
        if (reported) {
          reset = true;
        }
        continue;
      }
      if (reset) {
        return `the announcement restarted inside transition ${transition}: it reset to 0 and then reported ${sample.value} without the transition ending`;
      }
      if (reported && sample.value < lastValue) {
        return `the announced progress went backwards inside transition ${transition}: ${lastValue} then ${sample.value}`;
      }
      reported = true;
      lastValue = sample.value;
    }
  }

  const advanced = groups.some(([, group]) => {
    const first = group.find((sample) => sample.pending);
    if (!first) {
      return false;
    }
    return group.some((sample) => sample.pending && (sample.value > first.value || sample.text !== first.text));
  });
  if (!advanced) {
    const [transition, group] = groups[0];
    return `the announcement never changed while transition ${transition} was pending: aria-valuenow ${group[0].value} and aria-valuetext "${group[0].text}" both stayed put across ${group.length} samples`;
  }

  return null;
}
