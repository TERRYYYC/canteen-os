import importlib.util
import sys
import unittest
from pathlib import Path

tools = Path(__file__).resolve().parents[2]/'scripts/video-evidence'
sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('folder',tools/'folder-recipes.py')
folder=importlib.util.module_from_spec(spec)
spec.loader.exec_module(folder)


from asr import bound_final_segment


class FolderImport(unittest.TestCase):
    def test_last_whisper_token_uses_real_audio_end_and_retains_original(self):
        result = {'segments':[{'start':30, 'end':32}]}
        bound_final_segment(result, 31531)
        self.assertEqual(result['segments'][0], {'start':30, 'end':31.531, 'modelEndSeconds':32})
        result = {'segments':[{'start':30, 'end':38}]}
        bound_final_segment(result, 31531)
        self.assertEqual(result['segments'][0]['end'], 38)

    def test_model_quotes_resolve_only_in_their_source_window(self):
        reading = {'titleRefs':['葱油拌面'], 'ingredients':[{'refs':['放入葱花','放入葱花','312']}],
                   'steps':[{'refs':['煮到收汁']}]}
        resolved = folder.resolve_observations(reading, [{'id':'s17','text':'接着放入葱花'},
                                                         {'id':'t12_3','text':'葱油拌面'}])
        self.assertEqual(resolved['titleRefs'], ['t12_3'])
        self.assertEqual(resolved['ingredients'][0]['refs'], ['s17'])
        self.assertEqual(resolved['steps'][0]['refs'], [])

    def test_unsupported_cooking_action_stays_out_of_recipe(self):
        raw=[{'id':'s1','text':'谢谢大家收看'}]
        candidate={'ingredients':[{'name':'绿豆面','evidenceIds':['s1']}],
                   'steps':[{'action':'加入绿豆面','evidenceIds':['s1']}]}
        self.assertTrue(folder.audit(candidate,raw))

    def test_matching_captions_and_audio_cannot_create_two_different_ingredients(self):
        raw = [dict(id='s1',kind='spoken',text='放入虾子',startMs=14000,endMs=15200),
               dict(id='t1',kind='subtitle',text='放入皮芽子',startMs=14200,endMs=14800)]
        candidate = {'ingredients':[{'name':'虾子','evidenceIds':['s1']},{'name':'皮芽子','evidenceIds':['t1']}],
                     'steps':[{'action':'放入虾子','evidenceIds':['s1']},{'action':'放入皮芽子','evidenceIds':['t1']}]}
        self.assertTrue(any('口播和字幕' in issue for issue in folder.audit(candidate,raw)))

    def test_background_words_are_not_quantities(self):
        raw=[dict(id='s1',text='放入青椒')]
        part={'title':'青椒','titleRefs':['s1'],'ingredients':[{'name':'青椒','refs':['s1'],'amount':'放入'}],
              'steps':[{'action':'放入青椒','refs':['s1']}]}
        candidate=folder.combine(raw,[(part,{'s1'})],{'sha256':'a'*64})
        self.assertIsNone(candidate['ingredients'][0]['rawQuantity'])

    def test_long_capture_keeps_last_observation(self):
        raw=[dict(id=f't{i}',kind='subtitle',startMs=i*500,endMs=i*500,text=str(i)) for i in range(1300)]
        rows=folder.capture_rows(raw)
        self.assertLessEqual(len(rows),1000)
        self.assertEqual(rows[-1]['endMs'],raw[-1]['endMs'])
        self.assertIn('1299',rows[-1]['text'])


if __name__=='__main__':
    unittest.main()
