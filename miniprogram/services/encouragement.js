const VOICE_PREFERENCE = 'qmytodo.encouragementEnabled';
const clips = [
  '你真棒！',
  '做得好，继续加油！',
  '又完成一项，给你点赞！',
  '你做到了，真了不起！',
  '每一小步都是进步！',
  '今天的努力，值得一个大拇指！',
  '任务完成，击个掌吧！',
  '好习惯，又长大了一点点！',
  '认真做完的你，真棒！',
  '叮咚，今天又进步了一点！',
  '真不错，你坚持下来了！',
  '给努力的自己鼓鼓掌吧！',
  '你的坚持，闪闪发光！',
  '完成啦，为自己开心一下吧！',
  '一步一步来，你做得很好！',
  '这件小事，你做得很用心！'
].map((text, index) => ({
  text,
  file: 'assets/encouragement/encouragement-' + ('0' + (index + 1)).slice(-2) + '.wav'
}));

function createEncouragement(platform, random = Math.random) {
  let lastClip;
  let stopPlayback;

  function stop() {
    if (stopPlayback) stopPlayback();
  }

  return {
    next() {
      const choices = clips.filter((clip) => clip !== lastClip);
      lastClip = choices[Math.floor(random() * choices.length)];
      return lastClip;
    },
    play(clip) {
      stop();
      let audio;
      let fs;
      let path;
      function finish() {
        if (stopPlayback !== finish) return;
        stopPlayback = null;
        if (audio) {
          try { audio.destroy(); } catch (error) { /* Audio is optional. */ }
        }
        if (path && fs) {
          try { fs.unlinkSync(path); } catch (error) { /* The scratch file will be overwritten on retry. */ }
        }
      }

      stopPlayback = finish;
      try {
        const device = platform();
        fs = device.getFileSystemManager();
        const bytes = fs.readFileSync(clip.file);
        // WeChat can cache decoded audio by source path. Each phrase needs its own file name.
        const fileName = clip.file.slice(clip.file.lastIndexOf('/') + 1);
        path = device.env.USER_DATA_PATH + '/qmytodo-' + fileName;
        fs.writeFileSync(path, bytes);
        audio = device.createInnerAudioContext();
        audio.onEnded(finish);
        audio.onError(finish);
        audio.src = path;
        audio.play();
      } catch (error) { finish(); }
    },
    stop
  };
}

module.exports = { createEncouragement, clips, VOICE_PREFERENCE };
