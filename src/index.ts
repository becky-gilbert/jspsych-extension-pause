import { JsPsych, JsPsychExtension, JsPsychExtensionInfo, ParameterType } from "jspsych";

import { version } from "../package.json";

interface ButtonLocationInterface {
  /**
   * Horizontal position of the pause button.
   * @default "right"
   */
  x?: "left" | "center" | "right";
  /**
   * Vertical position of the pause button.
   * @default "bottom"
   */
  y?: "top" | "middle" | "bottom";
}

interface InitializeParameters {
  /**
   * Whether or not the pause/unpause should be controlled with a keyboard key press.
   * @default true
   */
  allow_key_response?: boolean;
  /**
   * Which key to use to trigger the pause/unpause events. Must be a valid KeyboardEvent.key value.
   * @default ' '
   */
  key_pause_unpause?: string;
  /**
   * Whether or not the pause/unpause should be controlled with a button click.
   * @default false
   */
  allow_button_response?: boolean;
  /**
   * If allow_button_response is true, sets the location of the button on the screen.
   * @default { x: "right", y: "bottom" }
   */
  button_location?: ButtonLocationInterface;
  /**
   * Label on the button when the experiment is running (click to pause).
   * @default 'Pause experiment'
   */
  button_label_pause?: string;
  /**
   * Label on the button when the experiment is paused (click to resume).
   * @default 'Resume experiment'
   */
  button_label_resume?: string;
  /**
   * A function that generates the HTML for the pause/unpause button. Receives the button label
   * and a label index (0 = pause state, 1 = resume state). Return valid HTML for the button element.
   * @default (label) => `<button class="jspsych-btn">${label}</button>`
   */
  button_html?: (label: string, labelIndex: number) => string;
  /**
   * HTML to display in the overlay when the participant pauses the experiment.
   * @default '<p>The experiment has been paused.</p>'
   */
  pause_html?: string;
  /**
   * HTML to display in the overlay after the participant resumes, for unpause_delay milliseconds.
   * @default '<p>Get ready...</p>'
   */
  unpause_html?: string;
  /**
   * Duration in milliseconds to show the unpause_html before the trial resumes.
   * @default 3000
   */
  unpause_delay?: number;
  /**
   * Background color of the overlay shown when the experiment is paused.
   * Accepts any valid CSS color value (e.g. "white", "#fff", "rgb(0,0,0)", "rgba(255,255,255,0.9)").
   * @default "rgba(255, 255, 255, 0.9)"
   */
  pause_background_color?: string;
  /**
   * Background color of the overlay shown during the unpause countdown.
   * Accepts any valid CSS color value (e.g. "white", "#fff", "rgb(0,0,0)", "rgba(255,255,255,0.9)").
   * @default "rgba(255, 255, 255, 0.9)"
   */
  unpause_background_color?: string;
  /**
   * If true, the extension will set restart_trial: true in the trial data when the trial ends
   * while the experiment is paused. Use this with a loop_function that checks restart_trial to
   * repeat the trial after the participant resumes.
   * @default false
   */
  restart_after_pause?: boolean;
  /**
   * If true, shows a built-in animated countdown during the unpause delay, instead of unpause_html.
   * You can use the defaults or configure the countdown content/appearance with the unpause_countdown_* parameters.
   * @default false
   */
  use_unpause_countdown?: boolean;
  /**
   * HTML-formatted content shown at each countdown step, in display order (first element shown first).
   * The number of steps is determined by the length of this array. Each entry may be a
   * plain string or an HTML string (e.g. `"<strong>3</strong>"`).
   * Only used when use_unpause_countdown is true.
   * @default ["3", "2", "1"]
   */
  unpause_countdown_steps?: string[];
  /**
   * CSS declarations applied to the countdown container element, as a single style string.
   * Use this to control font size, color, font family, etc.
   * Note: do not override position, text-align, or height — those are required for the animation.
   * Only used when use_unpause_countdown is true.
   * @default "font-size:80px;color:black;"
   */
  unpause_countdown_style?: string;
}

// Per-trial params are the same set of options as InitializeParameters.
// Any param provided here overrides the global default for that trial only.
type OnStartParameters = InitializeParameters;

interface OnLoadParameters {}

interface OnFinishParameters {}

/**
 * **extension-pause**
 *
 * Add pause/unpause behavior to jsPsych trials.
 *
 * @author Becky Gilbert
 * @see {@link /extension-pause/README.md}}
 */
class PauseExtension implements JsPsychExtension {
  static info: JsPsychExtensionInfo = {
    name: "extension-pause",
    version: version,
    data: {
      /** Array of pause/unpause events. Each event is an object with a type and timestamp relative to trial onset. */
      pauseEvents: {
        type: ParameterType.COMPLEX,
        array: true,
        nested: {
          eventType: {
            type: ParameterType.SELECT,
            options: ["pause", "unpause"],
          },
          eventTime: {
            type: ParameterType.INT,
          },
        },
      },
      /** True if restart_after_pause is true and the trial was paused at some point. */
      restart_trial: {
        type: ParameterType.BOOL,
      },
    },
    citations: '__CITATIONS__',
  };

  private paused = false;
  private pauseEvents: Array<{ eventType: string; eventTime: number }> = [];
  private trialStartTime = 0;
  // Tracks plugin timers (registered via pluginAPI.setTimeout) so they can be paused/resumed.
  private pauseableTimeouts = new Map<number, {
    callback: () => void;
    delay: number;        // remaining delay at the time of the last schedule/reschedule
    scheduledAt: number;  // performance.now() when this schedule started
    windowHandle: number | null; // null while paused
  }>();
  private nextPauseableId = 1;
  private params: Required<InitializeParameters> = {
    allow_key_response: true,
    key_pause_unpause: " ",
    allow_button_response: false,
    button_location: { x: "right", y: "bottom" },
    button_label_pause: "Pause experiment",
    button_label_resume: "Resume experiment",
    button_html: (label: string) => `<button class="jspsych-btn">${label}</button>`,
    pause_html: "<p>The experiment has been paused.</p>",
    unpause_html: "<p>Get ready...</p>",
    unpause_delay: 3000,
    pause_background_color: "rgba(255, 255, 255, 0.9)",
    unpause_background_color: "rgba(255, 255, 255, 0.9)",
    restart_after_pause: false,
    use_unpause_countdown: false,
    unpause_countdown_steps: ["3", "2", "1"],
    unpause_countdown_style: "font-size:80px;color:black;",
  };
  // Effective params for the current trial: global defaults merged with any per-trial overrides.
  private trialParams: Required<InitializeParameters> = { ...this.params };
  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  // Active during pause and unpause countdown to block all keys from reaching the plugin.
  private blockAllKeysListener: ((e: KeyboardEvent) => void) | null = null;
  private buttonElement: HTMLElement | null = null;
  private overlayElement: HTMLDivElement | null = null;
  private unpauseTimeoutId: ReturnType<typeof setTimeout> | null = null;
  // Prevents re-triggering pause/unpause while the unpause countdown is running.
  private isCountingDown = false;

  constructor(private jsPsych: JsPsych) {}

  initialize = (params: InitializeParameters): Promise<void> => {
    this.params = { ...this.params, ...params };
    this.patchPluginApiTimeouts();
    return Promise.resolve();
  };

  on_start = (params: OnStartParameters = {}): void => {
    this.trialParams = {
      ...this.params,
      ...params,
      // Deep-merge button_location so a partial per-trial override (e.g. just x) preserves the global y.
      button_location: { ...this.params.button_location, ...(params.button_location ?? {}) },
    };
    this.paused = false;
    this.pauseEvents = [];
    this.isCountingDown = false;
  };

  on_load = ({}: OnLoadParameters = {}): void => {
    // Clean up listeners and button carried over from a previous trial that ended while paused.
    // on_finish preserved them so the user could trigger an unpause between trials.
    if (this.keyListener) {
      document.removeEventListener("keydown", this.keyListener, true);
      this.keyListener = null;
    }
    this.buttonElement?.remove();
    this.buttonElement = null;

    this.trialStartTime = performance.now();

    if (this.trialParams.allow_key_response) {
      this.keyListener = (e: KeyboardEvent) => {
        if (this.jsPsych.pluginAPI.compareKeys(e.key, this.trialParams.key_pause_unpause)) {
          e.stopPropagation();
          this.on_pause_restart_trigger();
        }
      };
      document.addEventListener("keydown", this.keyListener, true);
    }

    if (this.trialParams.allow_button_response) {
      this.buttonElement = document.createElement("div");
      this.styleButton(this.buttonElement);
      this.buttonElement.innerHTML = this.trialParams.button_html(this.trialParams.button_label_pause, 0);
      this.buttonElement.addEventListener("click", () => this.on_pause_restart_trigger());
      this.jsPsych.getDisplayContainerElement().appendChild(this.buttonElement);
    }
  };

  on_finish = ({}: OnFinishParameters = {}): { [key: string]: any } => {
    const hadPauseInThisTrial = this.pauseEvents.some((e) => e.eventType === "pause");
    const restart_trial = this.trialParams.restart_after_pause && hadPauseInThisTrial;

    if (this.paused) {
      // Trial ended while paused. Keep listeners and overlay active so the user can still
      // trigger an unpause. Don't call resumeExperiment() — the experiment stays paused.
      // on_load for the next trial (after the user unpauses) will clean up these listeners.
      return { pauseEvents: this.pauseEvents, restart_trial };
    }

    if (this.keyListener) {
      document.removeEventListener("keydown", this.keyListener, true);
      this.keyListener = null;
    }
    this.stopBlockingKeys();
    this.buttonElement?.remove();
    this.buttonElement = null;
    this.overlayElement?.remove();
    this.overlayElement = null;

    if (this.unpauseTimeoutId !== null) {
      // Trial ended during the unpause countdown. The scheduled resumeExperiment() was
      // just cancelled, so call it now to unblock the experiment timeline.
      clearTimeout(this.unpauseTimeoutId);
      this.unpauseTimeoutId = null;
      this.isCountingDown = false;
      this.jsPsych.resumeExperiment();
    }

    return { pauseEvents: this.pauseEvents, restart_trial };
  };

  private styleButton(button: HTMLElement): void {
    const { x = "right", y = "bottom" } = this.trialParams.button_location;
    button.style.position = "fixed";
    button.style.zIndex = "1000";

    if (x === "left") {
      button.style.left = "10px";
    } else if (x === "center") {
      button.style.left = "50%";
      button.style.transform = "translateX(-50%)";
    } else {
      button.style.right = "10px";
    }

    if (y === "top") {
      button.style.top = "10px";
    } else if (y === "middle") {
      button.style.top = "50%";
      button.style.transform = x === "center" ? "translate(-50%, -50%)" : "translateY(-50%)";
    } else {
      button.style.bottom = "10px";
    }
  }

  // Replaces pluginAPI.setTimeout/clearAllTimeouts with versions that support pause/resume.
  // Called once in initialize(). The patches stay in effect for the entire experiment.
  private patchPluginApiTimeouts(): void {
    const pluginAPI = this.jsPsych.pluginAPI;
    const originalClearAll = pluginAPI.clearAllTimeouts.bind(pluginAPI);

    pluginAPI.setTimeout = (callback: () => void, delay: number): number => {
      const id = this.nextPauseableId++;
      const scheduledAt = performance.now();
      const windowHandle = window.setTimeout(() => {
        this.pauseableTimeouts.delete(id);
        callback();
      }, delay);
      this.pauseableTimeouts.set(id, { callback, delay, scheduledAt, windowHandle });
      return windowHandle;
    };

    pluginAPI.clearAllTimeouts = (): void => {
      for (const info of this.pauseableTimeouts.values()) {
        if (info.windowHandle !== null) {
          window.clearTimeout(info.windowHandle);
        }
      }
      this.pauseableTimeouts.clear();
      originalClearAll();
    };
  }

  private pausePluginTimeouts(): void {
    const now = performance.now();
    for (const [id, info] of this.pauseableTimeouts) {
      if (info.windowHandle !== null) {
        window.clearTimeout(info.windowHandle);
        const remaining = Math.max(0, info.delay - (now - info.scheduledAt));
        this.pauseableTimeouts.set(id, { ...info, delay: remaining, scheduledAt: now, windowHandle: null });
      }
    }
  }

  private resumePluginTimeouts(): void {
    const now = performance.now();
    for (const [id, info] of this.pauseableTimeouts) {
      if (info.windowHandle === null) {
        const windowHandle = window.setTimeout(() => {
          this.pauseableTimeouts.delete(id);
          info.callback();
        }, info.delay);
        this.pauseableTimeouts.set(id, { ...info, scheduledAt: now, windowHandle });
      }
    }
  }

  // this doesn't block the pause/unpause key listener because that is registered first
  private startBlockingKeys(): void {
    if (this.blockAllKeysListener) return;
    this.blockAllKeysListener = (e: KeyboardEvent) => { e.stopPropagation(); e.preventDefault(); };
    document.addEventListener("keydown", this.blockAllKeysListener, true);
  }

  private stopBlockingKeys(): void {
    if (this.blockAllKeysListener) {
      document.removeEventListener("keydown", this.blockAllKeysListener, true);
      this.blockAllKeysListener = null;
    }
  }

  private buildCountdownHtml(): string {
    const { unpause_countdown_steps: steps, unpause_countdown_style: style, unpause_delay: delay } = this.trialParams;
    const n = steps.length;
    const duration = delay / 1000;

    const keyframes = steps.map((_, i) => {
      const start = Math.floor(i * 100 / n);
      const end = Math.floor((i + 1) * 100 / n);
      if (i === 0) {
        return `@keyframes ep-cd-${i}{0%,${end}%{opacity:1}${end + 1}%,100%{opacity:0}}`;
      } else if (i === n - 1) {
        return `@keyframes ep-cd-${i}{0%,${start}%{opacity:0}${start + 1}%,100%{opacity:1}}`;
      } else {
        return `@keyframes ep-cd-${i}{0%,${start}%{opacity:0}${start + 1}%,${end}%{opacity:1}${end + 1}%,100%{opacity:0}}`;
      }
    }).join('');

    const spans = steps.map((step, i) =>
      `<span style="grid-area:1/1;text-align:center;opacity:${i === 0 ? 1 : 0};animation:ep-cd-${i} ${duration}s linear forwards">${step}</span>`
    ).join('');

    return `<style>${keyframes}</style><div style="display:grid;${style}">${spans}</div>`;
  }

  private showOverlay(html: string, backgroundColor: string): void {
    if (!this.overlayElement) {
      this.overlayElement = document.createElement("div");
      Object.assign(this.overlayElement.style, {
        position: "fixed",
        top: "0",
        left: "0",
        width: "100%",
        height: "100%",
        zIndex: "999",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      });
      this.jsPsych.getDisplayContainerElement().appendChild(this.overlayElement);
    }
    this.overlayElement.style.backgroundColor = backgroundColor;
    this.overlayElement.innerHTML = html;
  }

  private on_pause_restart_trigger(): void {
    if (this.isCountingDown) return;

    this.paused = !this.paused;
    const eventTime = Math.round(performance.now() - this.trialStartTime);

    if (this.paused) {
      this.pauseEvents.push({ eventType: "pause", eventTime });
      this.pausePluginTimeouts();
      this.startBlockingKeys();
      this.jsPsych.pauseExperiment();
      this.showOverlay(this.trialParams.pause_html, this.trialParams.pause_background_color);
      if (this.buttonElement) {
        this.buttonElement.innerHTML = this.trialParams.button_html(this.trialParams.button_label_resume, 1);
      }
    } else {
      this.pauseEvents.push({ eventType: "unpause", eventTime });
      this.isCountingDown = true;
      const unpauseHtml = this.trialParams.use_unpause_countdown
        ? this.buildCountdownHtml()
        : this.trialParams.unpause_html;
      this.showOverlay(unpauseHtml, this.trialParams.unpause_background_color);
      if (this.buttonElement) {
        this.buttonElement.innerHTML = this.trialParams.button_html(this.trialParams.button_label_pause, 0);
        this.buttonElement.style.visibility = "hidden";
      }
      this.unpauseTimeoutId = setTimeout(() => {
        this.overlayElement?.remove();
        this.overlayElement = null;
        this.unpauseTimeoutId = null;
        this.isCountingDown = false;
        this.stopBlockingKeys();
        this.resumePluginTimeouts();
        if (this.buttonElement) {
          this.buttonElement.style.visibility = "visible";
        }
        this.jsPsych.resumeExperiment();
      }, this.trialParams.unpause_delay);
    }
  }
}

export default PauseExtension;
