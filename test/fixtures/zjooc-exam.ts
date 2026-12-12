/** Constructed from the observed DOM structure; no captured questions, identity or session data. */
export function zjoocExamFixture(): string {
  const group = (index: number, name: string, count: number, labels: string[]) => `<div class="el-col el-col-24">
    <div class="el-col el-col-24">${index}.${name}(共${count}题)</div><div class="common-question">
      ${Array.from({length:count},(_,i)=>`<div class="questiono-item"><div class="questiono-header">
        <b class="fl">${i+1}.</b><span class="fr">4分</span><h6>脱敏${name}样本 ${i+1}</h6></div>
        <div class="questiono-body"><div class="el-radio-group">${labels.map((label,j)=>`<label role="radio"${j===1?' aria-checked="true"':''} class="el-radio${j===1?' is-checked':''}">
          <span class="el-radio__input${j===1?' is-checked':''}"><span class="el-radio__inner"></span><input type="radio" class="el-radio__original" aria-hidden="true" tabindex="-1" name="qa-${index}-${i}" value="${j}"></span>
          <span class="el-radio__label">${String.fromCharCode(65+j)}. ${label}</span></label>`).join('')}</div></div></div>`).join('')}
    </div></div>`;
  return `<!doctype html><meta charset="utf-8"><title>浙学脱敏考试结构</title><div id="app">
    <main class="el-main common_look ucenter-student"><div class="common_look_header"><div class="common_look_header_button"><button type="button" data-native-action="back">返回</button></div></div>
      <div class="bg_w cleartop"><div class="ta-c common_look_title"><h6 class="ft18 pt50">脱敏考试结构回归</h6><p></p><p></p></div>
      <div class="common_look_main el-row el-row--flex"><div class="el-col el-col-24">
        ${group(1,'单选题',15,['甲','乙','丙','丁'])}${group(2,'判断题',10,['正确','错误'])}
        <div class="el-col el-col-24"><button type="button" class="el-button el-button--primary el-button--small" data-native-action="submit">提交</button></div>
      </div></div><div class="el-loading-mask" style="display:none"></div></div></main></div>`;
}
