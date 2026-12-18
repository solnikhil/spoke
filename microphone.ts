export function openMicrophone(deviceId: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId && { deviceId: { exact: deviceId } }),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

export function supportsSpeechTrack() {
  return Number(navigator.userAgent.match(/\bChrome\/(\d+)/)?.[1]) >= 135;
}
