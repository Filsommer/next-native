"use client";
"use web";
import { useEffect } from "react";

export function WebLogger() {
  useEffect(() => {
    console.log("NNRL web log secret=nnrl-web-log");
    console.info("NNRL web info secret=nnrl-web-info");
    console.debug("NNRL web debug secret=nnrl-web-debug");
    console.warn("NNRL web warn secret=nnrl-web-warn");
    console.error("NNRL web error secret=nnrl-web-error");
  }, []);
  return <p>web logged</p>;
}
