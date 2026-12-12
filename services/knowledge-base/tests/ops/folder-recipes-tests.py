import importlib.util
import sys
import unittest
from pathlib import Path

tools = Path(__file__).resolve().parents[2]/'scripts/video-evidence'
sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('folder',tools/'folder-recipes.py')
folder=importlib.util.module_from_spec(spec)
spec.loader.exec_module(folder)


class FolderImport(unittest.TestCase):
    def test_model_line_numbers_resolve_only_inside_the_current_window(self):
        reading = {'titleRefs':[2], 'ingredients':[{'refs':[1,1,312]}], 'steps':[{'refs':[3]}]}
        resolved = folder.resolve_line_numbers(reading, [{'id':'s17'},{'id':'t12_3'}])
        self.assertEqual(resolved['titleRefs'], ['t12_3'])
        self.assertEqual(resolved['ingredients'][0]['refs'], ['s17'])
        self.assertEqual(resolved['steps'][0]['refs'], [])

    def test_unsupported_cooking_action_stays_out_of_recipe(self):
        raw=[{'id':'s1','text':'谢谢大家收看'}]
        candidate={'ingredients':[{'name':'绿豆面','evidenceIds':['s1']}],
                   'steps':[{'action':'加入绿豆面','evidenceIds':['s1']}]}
        self.assertTrue(folder.audit(candidate,raw))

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
