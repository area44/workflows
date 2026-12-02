declare module "picomatch" {
  function picomatch(pattern: string, options?: unknown): (str: string) => boolean;
  export = picomatch;
}
