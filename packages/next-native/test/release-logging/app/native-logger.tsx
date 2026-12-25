"use client";
import { useEffect } from "react";

export function NativeLogger() {
  useEffect(() => {
    console.log("NNRL native log secret=nnrl-native-log");
    console.info("NNRL native info secret=nnrl-native-info");
    console.debug("NNRL native debug secret=nnrl-native-debug");
    console.warn("NNRL native warn secret=nnrl-native-warn");
    console.error("NNRL native error secret=nnrl-native-error");
  }, []);
  return <p>native logged</p>;
}
