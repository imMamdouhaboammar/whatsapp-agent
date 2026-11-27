import { expect, test } from 'bun:test';
import { planVoiceDesign } from '../src/ai/voice-design-planner';

test('AI chooses a bounded voice identity and separate delivery direction', async () => {
  const result = await planVoiceDesign({generateContent: async (contents, options) => {
    expect(contents[0]?.parts[0]?.text).toContain('مصري');
    expect(options?.responseMimeType).toBe('application/json');
    expect(options?.systemInstruction).toContain('alternatives');
    return {text:JSON.stringify({candidates:[{name:'Bright voice',description:'Bright timbre',style:'Energetic'},{name:'Cairo advisor',description:'Native Cairene Arabic speaker, medium-low warm timbre',style:'Conversational and reassuring'},{name:'Deep voice',description:'Deep resonance',style:'Slow'}],selectedIndex:1})};
  }},'مصري صوته هادي');
  expect(result).toEqual({name:'Cairo advisor',description:'Native Cairene Arabic speaker, medium-low warm timbre',style:'Conversational and reassuring'});
});

test('invalid AI plans never become voice creation instructions', async () => {
  const valid={name:'Voice',description:'warm',style:''};
  for (const payload of [{candidates:[{...valid,name:''},valid,valid],selectedIndex:0},{candidates:[{...valid,description:'x'.repeat(1001)},valid,valid],selectedIndex:0},{candidates:[{...valid,style:42},valid,valid],selectedIndex:0},{candidates:[valid,valid,valid],selectedIndex:3},{candidates:[valid],selectedIndex:0}]) {
    await expect(planVoiceDesign({generateContent:async()=>({text:JSON.stringify(payload)})},'Warm')).rejects.toThrow();
  }
});
