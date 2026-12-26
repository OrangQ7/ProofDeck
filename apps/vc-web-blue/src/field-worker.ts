import { compareFiles } from "./file-check";

self.onmessage = ({data:{files,zh}}) => {
  try { self.postMessage({checks:compareFiles(files,zh)}); }
  catch (error) { self.postMessage({error:String((error as Error).message)}); }
};
