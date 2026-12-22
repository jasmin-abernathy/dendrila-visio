#!/usr/bin/env python3
"""Convert a local avatar interview to MP4, without upload or modification of speech."""
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path, help='local recording (WebM or MP4)')
    parser.add_argument('output', type=Path, help='new MP4 file')
    parser.add_argument('--start', type=float, default=0, help='optional cut start in seconds')
    parser.add_argument('--end', type=float, help='optional cut end in seconds (relative to original)')
    args = parser.parse_args()
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        parser.error('ffmpeg and ffprobe are required (Kubuntu: sudo apt install ffmpeg)')
    if not args.input.is_file() or args.output.exists() or args.output.suffix.lower() != '.mp4':
        parser.error('input must exist; output must be a NEW .mp4 file')
    if not args.output.parent.is_dir():
        parser.error('output directory does not exist')
    if args.start < 0 or args.end is not None and args.end <= args.start:
        parser.error('invalid cut bounds')
    src, dst = args.input.resolve(), args.output.resolve()
    data = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(src)]))
    kinds = {s.get('codec_type') for s in data.get('streams', [])}
    if not {'video','audio'} <= kinds:
        parser.error('recording must contain both video and audio')
    # Write into the destination directory; publish atomically only after FFmpeg succeeds.
    with tempfile.TemporaryDirectory(prefix='.interview-', dir=dst.parent) as temp:
        partial = Path(temp)/'result.mp4'
        cmd = ['ffmpeg','-hide_banner','-nostdin','-n','-i',str(src)]
        if args.start:
            cmd += ['-ss',str(args.start)]
        if args.end is not None:
            cmd += ['-t',str(args.end-args.start)]
        cmd += ['-map','0:v:0','-map','0:a:0','-map_metadata','-1','-map_chapters','-1',
                '-c:v','libx264','-preset','medium','-crf','20','-pix_fmt','yuv420p',
                '-af','loudnorm=I=-16:TP=-1.5:LRA=11','-c:a','aac','-b:a','160k','-ar','48000',
                '-movflags','+faststart',str(partial)]
        subprocess.run(cmd, check=True)
        result = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(partial)]))
        if not {'video','audio'} <= {s.get('codec_type') for s in result['streams']}:
            raise RuntimeError('invalid export')
        # No overwrite, including if another process created that path in the meantime.
        import os
        os.link(partial,dst)
    print(f'Exported locally: {dst}\nReview all images and audio before publishing. No file sent.')

if __name__ == '__main__':
    try: main()
    except (subprocess.CalledProcessError, OSError, RuntimeError) as err:
        print(f'Export failed: {err}',file=sys.stderr)
        sys.exit(1)
