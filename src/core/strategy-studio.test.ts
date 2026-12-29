import { describe, expect, it } from "vitest";
import { backtestStrategy, calculateIndicators, type StrategyDefinition } from "./strategy-studio";

const entry = (contract:"EVEN_ODD"|"RISE_FALL", side:"ODD"|"FALL", streak:2):StrategyDefinition => ({
  version:1,name:"test",blocks:[{id:"entry",kind:"ENTRY",contract,side,streak,digit:0}],
});
const tick = (epoch:number,quote:string)=>({epoch,quote});

describe("strategy studio indicators",()=>{
  it("calculates SMA, EMA, RSI and Bollinger bands after warmup",()=>{
    const values=Array.from({length:30},(_,i)=>100+i);
    const result=calculateIndicators(values,14);
    expect(result.sma).toBe(122.5);
    expect(result.ema).not.toBeNull();
    expect(result.rsi).toBe(100);
    expect(result.bollingerUpper).toBeGreaterThan(result.sma!);
    expect(result.bollingerLower).toBeLessThan(result.sma!);
    expect(result.macd).not.toBeNull();
    expect(result.momentum).toBe(14);
  });
});

describe("strategy studio historical replay",()=>{
  it("replays an Even/Odd opposite-streak return entry",()=>{
    const ticks=[...Array.from({length:26},(_,i)=>tick(i,"100.2")),tick(26,"100.5"),tick(27,"100.7")];
    const result=backtestStrategy(ticks,entry("EVEN_ODD","ODD",2));
    expect(result.signals).toBe(1);
    expect(result.wins).toBe(1);
    expect(result.losses).toBe(0);
    expect(result.netUnits).toBe(1);
  });

  it("uses the next price movement for Rise/Fall settlement",()=>{
    const prices=Array.from({length:26},(_,i)=>100+i/10);
    prices.push(102.4,102.3);
    const ticks=prices.map((value,i)=>tick(i,value.toFixed(1)));
    const result=backtestStrategy(ticks,entry("RISE_FALL","FALL",2));
    expect(result.signals).toBe(1);
    expect(result.wins).toBe(1);
  });

  it("rejects a replay without an entry block",()=>{
    expect(()=>backtestStrategy([tick(0,"100.1")],{version:1,name:"empty",blocks:[]})).toThrow("entry block");
  });
});
