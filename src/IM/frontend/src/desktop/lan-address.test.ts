import {it, expect} from "vitest";
import cases from "../../../shared/lan-address-vectors.json";
import {parseLanAddress} from "./lan-address";

it.each(cases)("parses only one private LAN endpoint in $input", ({input, origin}) => {
  expect(parseLanAddress(input)).toBe(origin);
});
