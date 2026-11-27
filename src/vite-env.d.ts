/// <reference types="vite/client" />

declare module '@heartexlabs/label-studio/build/static/css/main.css';
declare module '@heartexlabs/label-studio/build/static/js/main.js' {
  const LabelStudio: any;
  export default LabelStudio;
}

interface Window {
  LabelStudio?: any;
}
