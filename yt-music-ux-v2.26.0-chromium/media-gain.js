(() => {
  "use strict";

  const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  const outputs = new WeakMap();

  function owned(media) {
    const output = outputs.get(media);
    const descriptor = Object.getOwnPropertyDescriptor(media, "volume");
    if (output && output.get === descriptor?.get && output.set === descriptor?.set) return output;
    outputs.delete(media);
    return null;
  }

  function apply(media, output) {
    let volume = output.requested;
    for (const gain of output.gains.values()) volume *= gain;
    const previous = native.get.call(media);
    if (previous !== volume && (volume === 0 || Math.abs(previous - volume) >= 0.0005)) {
      native.set.call(media, volume);
    }
  }

  function set(media, feature, gain) {
    if (!native?.get || !native.set) return false;
    let output = owned(media);
    if (!output) {
      if (Object.hasOwn(media, "volume") || !Object.isExtensible(media)) return false;
      output = { requested: native.get.call(media), gains: new Map() };
      output.get = () => output.requested;
      output.set = (value) => {
        const number = +value;
        if (!Number.isFinite(number) || number < 0 || number > 1) {
          native.set.call(media, value);
          return;
        }
        output.requested = number;
        apply(media, output);
      };
      Object.defineProperty(media, "volume", {
        configurable: true, get: output.get, set: output.set,
      });
      outputs.set(media, output);
    }
    output.gains.set(feature, gain);
    apply(media, output);
    return true;
  }

  function clear(media, feature) {
    const output = owned(media);
    if (!output?.gains.delete(feature)) return;
    if (output.gains.size) {
      apply(media, output);
      return;
    }
    delete media.volume;
    outputs.delete(media);
    native.set.call(media, output.requested);
  }

  globalThis.YTMusicUXMediaGain = Object.freeze({ set, clear });
})();
