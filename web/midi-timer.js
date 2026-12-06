let timer;

self.onmessage = ({ data: delay }) => {
  clearTimeout(timer);
  timer = setTimeout(() => self.postMessage(null), delay);
};
