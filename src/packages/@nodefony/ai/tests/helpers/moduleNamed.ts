import { Module } from "nodefony";

/** Un module réduit à son nom npm — la seule chose que la fabrique en lit. */
export function moduleNamed(name: string): Module {
  const module: Module = Object.create(Module.prototype);
  module.getModuleName = () => name;
  return module;
}
