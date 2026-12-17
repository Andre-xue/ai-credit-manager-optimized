import { describe, it, expect } from 'vitest'
import { doubaoABogus, sm3 } from './doubaoSign'

describe('豆包 a_bogus 签名（677）', () => {
  it('SM3 标准向量 abc', () => {
    const hex = [...sm3(new TextEncoder().encode('abc'))].map(b => b.toString(16).padStart(2, '0')).join('')
    expect(hex).toBe('66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0')
  })
  it('固定噪声/时钟下与参考实现逐字一致', () => {
    const seq = [0.13, 0.57, 0.91, 0.02, 0.44, 0.78, 0.25, 0.66, 0.99, 0.31]
    let i = 0
    const v = doubaoABogus(
      'Mozilla/5.0 Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/2.32.6 SamanExplorer',
      'aid=497858&msToken=abc%3D',
      '{"scene":"pc_incentive_task_mvp_v3"}',
      { rng: () => seq[i++ % seq.length], nowMs: 1766000000000 },
    )
    expect(v).toBe('OfUfgHtwD25jOdMtuKGgSrxRJ9cMrsWy5FiobTA57oKXcHMOdcluOxOKGPNm4ufj7SswwF37Ax80YdVazYfPU2HkKmpfSmXWrt5CIX6oZqq4GFkQLNbzeu6FFw0n0bsq-A5Gi1WI8UrogfVAiNQL/plyyKoeQRuBP1xjk/TbT9sg10LADpnrPdSkuh5j')
  })
})
